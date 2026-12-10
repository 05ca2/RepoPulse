// 核心服务入口：提供 HTTP API、WebSocket 事件推送与本地面板静态托管
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createRouter } from "./core/http.js";
import { listConnectorsCached, invalidateConnectorCache } from "./connectors/index.js";
import { createAuth, COOKIE_NAME, ADMIN_EMAIL } from "./core/auth.js";
import { createFeedbackStore } from "./core/feedback.js";
import { createEventBus } from "./core/eventBus.js";
import { startWatcher } from "./core/watcher.js";
import { createRuleEngine } from "./core/rules.js";
import { checkHealth } from "./core/health.js";
import { organizeFile } from "./core/organizer.js";
import { listModelProfiles, resolveModelProfile } from "./core/models.js";
import {
  listProfiles as listModelStore,
  createProfile as createModelProfile,
  updateProfile as updateModelProfile,
  removeProfile as removeModelProfile,
  setDefaultProfile
} from "./core/modelStore.js";
import { describeEnvFields, writeEnvKeys, setConnectorEnabled } from "./core/envconfig.js";
import { buildReadyEvent, enrichReadyEvent } from "./core/ruleAgent.js";

// 规则就绪反馈：先立刻写本地就绪事件（界面马上可见），
// 再在后台用该规则选的模型分析配置，成功后更新同一条事件。
function emitRuleReady(rule, reason) {
  const event = buildReadyEvent(ROOT, rule, reason);
  bus.append(event);
  if (!event.payload.analyzing) return; // 没配模型就不用后台分析
  enrichReadyEvent(ROOT, rule, event)
    .then((payload) => {
      // 成功则写模型分析结果；失败（null）也要清掉「分析中」标记
      bus.update(event.id, {
        payload: payload || { ...event.payload, analyzing: false }
      });
    })
    .catch((err) => {
      console.warn("[ruleAgent] 模型分析失败，保留本地就绪说明:", err.message);
      bus.update(event.id, { payload: { ...event.payload, analyzing: false } });
    });
}
import { createWorkspaces } from "./core/workspaces.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// 启动时把项目 .env 加载进 process.env（系统已有环境变量优先，不覆盖）。
// 之前只在写入时同步内存、重启后丢失，导致界面填的 key 重启就失效。
try {
  const envText = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
  for (const line of envText.split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {
  // .env 不存在没关系
}

const PORT = Number(process.env.CORE_PORT || 3000);

// 运行时目录在首次启动即建好，后续 watcher 直接写入
for (const dir of ["inbox", "data", "data/organized", "logs"]) {
  fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
}

const router = createRouter();
const auth = createAuth(ROOT);
const feedback = createFeedbackStore(ROOT);
const bus = createEventBus(ROOT);
const rules = createRuleEngine(ROOT);
const workspaces = createWorkspaces(ROOT);

// 通用登录校验：返回会话或 null（事件/规则/健康属于本地数据，需登录）
function requireLogin(ctx) {
  return auth.sessionUser(ctx.cookies[COOKIE_NAME]);
}

// 设置会话 Cookie（HttpOnly 防止 XSS 窃取）
// maxAgeSec > 0 时写入 Max-Age，浏览器会持久保存，到期自动失效；否则为会话级 cookie（关闭浏览器即失效）
function setSessionCookie(res, token, maxAgeSec = 0) {
  let cookie = COOKIE_NAME + "=" + encodeURIComponent(token) + "; Path=/; HttpOnly; SameSite=Lax";
  if (maxAgeSec > 0) {
    cookie += "; Max-Age=" + Math.floor(maxAgeSec);
    cookie += "; Expires=" + new Date(Date.now() + maxAgeSec * 1000).toUTCString();
  }
  res.setHeader("Set-Cookie", cookie);
}

// ===== 认证 API =====
router.post("/api/auth/register", (ctx) => {
  const { email, password, purpose, rememberDays } = ctx.body || {};
  const result = auth.register({ email, password, purpose });
  if (!result.ok) { ctx.json(ctx.res, 400, result); return; }
  // 注册成功后自动登录，创建会话
  const session = auth.login(email, password, { rememberDays });
  setSessionCookie(ctx.res, session.token, (session.rememberDays || 0) * 86400);
  ctx.json(ctx.res, 200, { ok: true, user: result.user, token: session.token });
});

router.post("/api/auth/login", (ctx) => {
  const { email, password, rememberDays } = ctx.body || {};
  const result = auth.login(email, password, { rememberDays });
  if (!result.ok) { ctx.json(ctx.res, 401, result); return; }
  setSessionCookie(ctx.res, result.token, (result.rememberDays || 0) * 86400);
  ctx.json(ctx.res, 200, result);
});

router.post("/api/auth/logout", (ctx) => {
  auth.logout(ctx.cookies[COOKIE_NAME]);
  setSessionCookie(ctx.res, "");
  ctx.json(ctx.res, 200, { ok: true });
});

router.get("/api/auth/me", (ctx) => {
  const sess = auth.requireAuth(ctx);
  if (!sess) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  ctx.json(ctx.res, 200, { ok: true, user: sess.user, frozen: sess.frozen });
});

// ===== 反馈 API（登录即可，冻结用户也可提交） =====
router.get("/api/feedback/mine", (ctx) => {
  const token = ctx.cookies[COOKIE_NAME];
  const user = auth.sessionUser(token);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  ctx.json(ctx.res, 200, { ok: true, items: feedback.listByUser(user.id) });
});

router.post("/api/feedback", (ctx) => {
  const token = ctx.cookies[COOKIE_NAME];
  const user = auth.sessionUser(token);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  const result = feedback.add(user, {
    type: ctx.body?.type,
    content: ctx.body?.content,
    fromFrozen: user.frozen
  });
  if (!result.ok) { ctx.json(ctx.res, 400, result); return; }
  ctx.json(ctx.res, 200, result);
});

// ===== 管理员 API =====
function requireAdmin(ctx) {
  const sess = auth.requireAuth(ctx);
  if (!sess || sess.frozen) return null;
  if (sess.user.role !== "admin") return null;
  return sess;
}

router.get("/api/admin/users", (ctx) => {
  if (!requireAdmin(ctx)) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }
  ctx.json(ctx.res, 200, { ok: true, users: auth.listUsers() });
});

router.post("/api/admin/users/:id/freeze", (ctx) => {
  if (!requireAdmin(ctx)) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }
  const result = auth.setFrozen(ctx.params.id, ctx.body?.frozen !== false);
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

router.get("/api/admin/feedback", (ctx) => {
  if (!requireAdmin(ctx)) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }
  ctx.json(ctx.res, 200, { ok: true, items: feedback.list() });
});

router.post("/api/admin/feedback/:id/status", (ctx) => {
  if (!requireAdmin(ctx)) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }
  const result = feedback.setStatus(ctx.params.id, ctx.body?.status);
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

router.get("/api/admin/info", (ctx) => {
  if (!requireAdmin(ctx)) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }
  ctx.json(ctx.res, 200, { ok: true, adminEmail: ADMIN_EMAIL });
});

router.get("/health", (ctx) => {
  ctx.json(ctx.res, 200, { status: "ok" });
});

router.get("/api/info", (ctx) => {
  ctx.json(ctx.res, 200, { name: "RepoPulse", version: "0.2.0", phase: 1 });
});

// ===== 事件 / 规则 / 健康 API =====
router.get("/api/events/recent", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  const limit = Number(ctx.query.limit || 100);
  ctx.json(ctx.res, 200, { ok: true, events: bus.recent(limit) });
});

router.get("/api/stats", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  ctx.json(ctx.res, 200, { ok: true, stats: bus.stats() });
});

router.get("/api/rules", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  ctx.json(ctx.res, 200, { ok: true, rules: rules.list(), settings: rules.settings() });
});

// 每条规则的今日执行情况（次数/成功/失败/最后执行时间）
router.get("/api/rules/activity", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  ctx.json(ctx.res, 200, { ok: true, activity: bus.ruleActivity() });
});

// 立即运行一条规则：往 inbox 写一份测试文件，走完整「watcher → 规则 → 整理」链路
router.post("/api/rules/:id/run", async (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (user.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const rule = rules.list().find((r) => r.id === ctx.params.id);
  if (!rule) { ctx.json(ctx.res, 404, { ok: false, error: "规则不存在" }); return; }
  if (!rule.enabled) { ctx.json(ctx.res, 400, { ok: false, error: "规则未启用，请先打开开关" }); return; }

  // 选一个规则接受的文件类型（默认 .md）
  const ext = (rule.match?.exts || []).find((e) => [".md", ".txt", ".csv"].includes(e)) || ".md";
  const name = `__repopulse_test_${rule.id}_${Date.now()}${ext}`;
  const filePath = path.join(ROOT, "inbox", name);
  const content = [
    `# 自动化规则运行测试 · ${rule.name}`,
    "",
    `这是一条由「立即运行」生成的测试文件，用于验证规则 ${rule.id} 的完整执行链路。`,
    `生成时间：${new Date().toLocaleString("zh-CN")}`,
    "",
    "如果这条规则配置正确，它应该会自动匹配本文件并执行相应动作；结果会出现在实时事件流中。",
    ""
  ].join("\n");
  try {
    fs.writeFileSync(filePath, content, "utf8");
  } catch (err) {
    ctx.json(ctx.res, 500, { ok: false, error: `写入测试文件失败：${err.message}` });
    return;
  }
  ctx.json(ctx.res, 200, { ok: true, file: `inbox/${name}`, message: "已生成测试文件，规则将自动执行；请在事件流查看结果" });
});

router.post("/api/rules/:id/toggle", async (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (user.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const result = rules.toggle(ctx.params.id, ctx.body?.enabled !== false);
  // 重新启用时写一条「就绪」事件：说明这条规则已经恢复工作
  if (result.ok && ctx.body?.enabled !== false) {
    const rule = rules.list().find((r) => r.id === ctx.params.id);
    if (rule) emitRuleReady(rule, "enabled");
  }
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

// 创建自定义自动化规则（应用内「新建规则」表单提交到这里）
router.post("/api/rules", async (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (user.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const result = rules.addCustom({
    name: ctx.body?.name,
    description: ctx.body?.description,
    exts: ctx.body?.exts,
    maxGarbledScore: ctx.body?.maxGarbledScore,
    action: ctx.body?.action,
    modelProfile: ctx.body?.modelProfile
  });
  // 规则保存后：用它选中的模型分析配置，往事件流写一条「已就绪，开始工作」
  if (result.ok) {
    const rule = rules.list().find((r) => r.id === result.rule.id);
    if (rule) emitRuleReady(rule, "created");
  }
  ctx.json(ctx.res, result.ok ? 200 : 400, result);
});

// 删除自定义自动化规则（内置规则不可删，只能停用）
router.delete("/api/rules/:id", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (user.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const result = rules.removeCustom(ctx.params.id);
  if (result.ok) workspaces.detachRule(ctx.params.id); // 同步清理工作区引用
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

// 模型档位列表（供规则配置选择；只返回名称与可用性，绝不返回 key）
router.get("/api/models", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  ctx.json(ctx.res, 200, { ok: true, profiles: listModelProfiles(ROOT) });
});

// ===== 设置里的模型管理（档位增删改写 + key 配置） =====
// 读取（登录可见）：脱敏视图，不返回任何 key 明文
router.get("/api/model-profiles", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  const profiles = listModelStore(ROOT);
  const defaultProfile = profiles.find((p) => p.default)?.id || "";
  ctx.json(ctx.res, 200, { ok: true, profiles, defaultProfile });
});

// 新增档位：如果有 apiKey，自动分配环境变量名写入 .env，档位只存引用
router.post("/api/model-profiles", (ctx) => {
  const sess = requireAdmin(ctx);
  if (!sess) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }
  const b = ctx.body || {};
  const cleanId = String(b.id || "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,40}$/.test(cleanId)) {
    ctx.json(ctx.res, 400, { ok: false, error: "ID 只能用小写字母、数字、连字符、下划线" });
    return;
  }
  const apiKeyEnv = "MODELPROFILE_" + cleanId.toUpperCase().replace(/[^A-Z0-9_]/g, "_") + "_KEY";
  const key = String(b.apiKey || "").trim();
  if (key) {
    const envResult = writeEnvKeys(ROOT, { [apiKeyEnv]: key });
    if (!envResult.ok) { ctx.json(ctx.res, 500, envResult); return; }
  }
  const result = createModelProfile(ROOT, {
    id: cleanId,
    provider: b.provider,
    baseURL: b.baseURL,
    model: b.model,
    apiKeyEnv: key ? apiKeyEnv : ""
  });
  ctx.json(ctx.res, result.ok ? 200 : 400, result);
});

// 编辑档位（留空 apiKey 表示不修改 key；填了则覆盖 .env 里对应变量）
router.put("/api/model-profiles/:id", (ctx) => {
  const sess = requireAdmin(ctx);
  if (!sess) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }
  const b = ctx.body || {};
  const existing = listModelStore(ROOT).find((p) => p.id === ctx.params.id);
  if (!existing) { ctx.json(ctx.res, 404, { ok: false, error: "档位不存在" }); return; }

  const key = String(b.apiKey || "").trim();
  let apiKeyEnv = existing.apiKeyEnv;
  if (key) {
    // 老档位可能没有自己的变量（如 fast 用 OPENAI_API_KEY）：生成一个专用变量给新 key
    if (!apiKeyEnv) {
      apiKeyEnv = "MODELPROFILE_" + ctx.params.id.toUpperCase().replace(/[^A-Z0-9_]/g, "_") + "_KEY";
    }
    const envResult = writeEnvKeys(ROOT, { [apiKeyEnv]: key });
    if (!envResult.ok) { ctx.json(ctx.res, 500, envResult); return; }
  }
  const result = updateModelProfile(ROOT, ctx.params.id, {
    provider: b.provider,
    baseURL: b.baseURL,
    model: b.model,
    apiKeyEnv
  });
  ctx.json(ctx.res, result.ok ? 200 : 400, result);
});

router.delete("/api/model-profiles/:id", (ctx) => {
  const sess = requireAdmin(ctx);
  if (!sess) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }
  // 有规则正在用这个档位时拒绝删除，避免规则执行时找不到模型
  const usedBy = rules.list().filter((r) => r.modelProfile === ctx.params.id).map((r) => r.name);
  if (usedBy.length) {
    ctx.json(ctx.res, 409, {
      ok: false,
      error: `有 ${usedBy.length} 条规则正在使用「${ctx.params.id}」：${usedBy.join("、")}。请先把它们改成其它模型再删除。`
    });
    return;
  }
  const result = removeModelProfile(ROOT, ctx.params.id);
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

router.put("/api/model-profiles/:id/default", (ctx) => {
  const sess = requireAdmin(ctx);
  if (!sess) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }
  const result = setDefaultProfile(ROOT, ctx.params.id);
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

// 给单条规则设置模型（内置/自定义都支持）：档位必须真实存在，空串表示恢复默认
router.post("/api/rules/:id/model", async (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (user.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const profile = String(ctx.body?.modelProfile || "").trim();
  if (profile && !listModelProfiles(ROOT).some((p) => p.id === profile)) {
    ctx.json(ctx.res, 400, { ok: false, error: "模型档位不存在" });
    return;
  }
  const result = rules.setModelProfile(ctx.params.id, profile);
  // 改完模型重新分析并报告就绪状态
  if (result.ok) {
    const rule = rules.list().find((r) => r.id === ctx.params.id);
    if (rule) emitRuleReady(rule, "model-changed");
  }
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

// ===== 账户设置：改密码 / 昵称 / 头像 =====
router.post("/api/auth/change-password", (ctx) => {
  const sess = auth.requireAuth(ctx);
  if (!sess) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (sess.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const result = auth.changePassword(sess.user.id, ctx.body?.oldPassword, ctx.body?.newPassword);
  ctx.json(ctx.res, result.ok ? 200 : 400, result);
});

router.post("/api/auth/profile", (ctx) => {
  const sess = auth.requireAuth(ctx);
  if (!sess) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (sess.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const result = auth.updateProfile(sess.user.id, { displayName: ctx.body?.displayName });
  ctx.json(ctx.res, result.ok ? 200 : 400, result);
});

// 头像上传：body 是 JSON { image: dataURL }（前端 canvas 压缩后的小图）
router.post("/api/auth/avatar", (ctx) => {
  const sess = auth.requireAuth(ctx);
  if (!sess) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (sess.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const result = auth.saveAvatar(sess.user.id, ctx.body?.image);
  ctx.json(ctx.res, result.ok ? 200 : 400, result);
});

// 头像读取（无需登录？头像属个人数据——要求登录，<img> 标签会带 cookie 自动生效）
router.get("/api/avatars/:id", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.res.writeHead(404); ctx.res.end(); return; }
  const found = auth.avatarFile(ctx.params.id);
  if (!found) { ctx.res.writeHead(404); ctx.res.end(); return; }
  const mime = { ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp" }[found.ext] || "application/octet-stream";
  const data = fs.readFileSync(found.file);
  ctx.res.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": data.length,
    "Cache-Control": "no-cache" // 头像更新后立即生效
  });
  ctx.res.end(data);
});

router.get("/api/health/status", async (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  ctx.json(ctx.res, 200, await checkHealth(ROOT));
});

// 手动整理单个事件（自动规则未命中时的兜底操作）
router.post("/api/events/:id/organize", async (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (user.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const evt = bus.recent(500).find((e) => e.id === ctx.params.id);
  if (!evt) { ctx.json(ctx.res, 404, { ok: false, error: "事件不存在" }); return; }
  // 事件记录了命中规则，取该规则配置的模型档位（无则纯确定性整理）
  const ruleId = evt.payload?.rule ? String(evt.payload.rule) : "";
  const rule = ruleId ? rules.findRule(ruleId) : null;
  const model = rule?.modelProfile ? resolveModelProfile(ROOT, rule.modelProfile) : null;
  const result = await organizeFile(ROOT, evt.path, { model });
  if (result.ok) {
    bus.update(evt.id, { status: "done", payload: { ...evt.payload, output: result.outPath } });
  } else {
    bus.update(evt.id, { status: "failed", payload: { ...evt.payload, error: result.reason } });
  }
  ctx.json(ctx.res, result.ok ? 200 : 422, result);
});

// 确认队列：待人工确认的事件（failed 或需编码判断的）
router.get("/api/queue/pending", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  const items = bus.recent(500).filter((e) => e.status === "pending" || e.status === "failed");
  ctx.json(ctx.res, 200, { ok: true, items });
});

// 连接器状态列表（不返回任何密钥）
router.get("/api/connectors", (ctx) => {
  ctx.json(ctx.res, 200, { connectors: listConnectorsCached(ROOT) });
});

// ===== 连接配置：应用内填写 .env 凭证 =====
// 读取（登录可见）：返回字段的配置状态与脱敏预览，绝不回显 secret 全文
router.get("/api/connector-config", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  ctx.json(ctx.res, 200, { ok: true, ...describeEnvFields(ROOT) });
});

// 写入（仅管理员）：原地更新 .env 指定键，可选同时设置连接器启用开关
router.post("/api/connector-config", (ctx) => {
  const sess = requireAdmin(ctx);
  if (!sess) { ctx.json(ctx.res, 403, { ok: false, error: "需要管理员权限" }); return; }

  const updates = {};
  const body = ctx.body || {};
  if (body.fields && typeof body.fields === "object") {
    for (const [key, value] of Object.entries(body.fields)) {
      updates[key] = value; // 传了就更新（含清空为 ""）
    }
  }
  let envResult = { ok: true, updated: [], added: [] };
  if (Object.keys(updates).length) {
    envResult = writeEnvKeys(ROOT, updates);
    if (!envResult.ok) { ctx.json(ctx.res, 500, envResult); return; }
  }

  let enableResult = null;
  if (body.enabled && typeof body.enabled === "object") {
    for (const [id, value] of Object.entries(body.enabled)) {
      enableResult = setConnectorEnabled(ROOT, id, value);
      if (!enableResult.ok) { ctx.json(ctx.res, 500, enableResult); return; }
    }
  }

  invalidateConnectorCache(); // 让连接器状态立即反映新配置
  ctx.json(ctx.res, 200, { ok: true, env: envResult, enabled: enableResult });
});

// 连接仓库：用 gh CLI 打开浏览器认证（仅 GitHub）
router.post("/api/connectors/:id/connect", (ctx) => {
  if (ctx.params.id !== "github") {
    ctx.json(ctx.res, 400, { ok: false, error: "该连接器暂不支持一键连接" });
    return;
  }
  invalidateConnectorCache();
  ctx.json(ctx.res, 200, {
    ok: true,
    hint: "请在终端运行 gh auth login 完成 GitHub 认证，然后刷新页面"
  });
});

// ===== 工作区：归类自动化规则 =====
function requireWorkspaceUser(ctx) {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return null; }
  if (user.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return null; }
  return user;
}

router.get("/api/workspaces", (ctx) => {
  if (!requireWorkspaceUser(ctx)) return;
  ctx.json(ctx.res, 200, { ok: true, workspaces: workspaces.list() });
});

router.post("/api/workspaces", (ctx) => {
  if (!requireWorkspaceUser(ctx)) return;
  const result = workspaces.create({
    name: ctx.body?.name,
    description: ctx.body?.description,
    repoUrl: ctx.body?.repoUrl
  });
  ctx.json(ctx.res, result.ok ? 200 : 400, result);
});

router.put("/api/workspaces/:id", (ctx) => {
  if (!requireWorkspaceUser(ctx)) return;
  const result = workspaces.update(ctx.params.id, {
    name: ctx.body?.name,
    description: ctx.body?.description,
    repoUrl: ctx.body?.repoUrl
  });
  ctx.json(ctx.res, result.ok ? 200 : (result.error === "工作区不存在" ? 404 : 400), result);
});

router.delete("/api/workspaces/:id", (ctx) => {
  if (!requireWorkspaceUser(ctx)) return;
  const result = workspaces.remove(ctx.params.id);
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

// 工作区内添加/移出自动化规则
router.post("/api/workspaces/:id/rules", (ctx) => {
  if (!requireWorkspaceUser(ctx)) return;
  const ruleId = String(ctx.body?.ruleId || "");
  // 校验规则真实存在，防止挂上幽灵引用
  if (!ruleId || !rules.findRule(ruleId)) {
    ctx.json(ctx.res, 400, { ok: false, error: "规则不存在" });
    return;
  }
  const result = workspaces.addRule(ctx.params.id, ruleId);
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

router.delete("/api/workspaces/:id/rules/:ruleId", (ctx) => {
  if (!requireWorkspaceUser(ctx)) return;
  const result = workspaces.removeRule(ctx.params.id, ctx.params.ruleId);
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
});

// 网关内部转发入口（Phase 3 补齐验签与事件落盘）
router.post("/internal/events", (ctx) => {
  const evt = ctx.body;
  ctx.json(ctx.res, 200, { ok: true, id: evt?.id ?? null });
});

router.serveStatic(path.join(ROOT, "src/ui"));

const server = router.listen(PORT, "127.0.0.1", () => {
  console.log(`[core] http://127.0.0.1:${PORT} (ws: /ws)`);
});

const wss = new WebSocketServer({ server, path: "/ws" });

// 新连接先补发最近事件，避免「刷新后面板空白」
wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "hello", ts: new Date().toISOString() }));
  for (const evt of bus.recent(50).slice().reverse()) {
    ws.send(JSON.stringify({ type: "event", event: evt }));
  }
});

// 事件总线 → 所有在线客户端广播
bus.subscribe((payload) => {
  if (payload.type === "event.update") {
    broadcast({ type: "event.update", event: payload.event });
  } else {
    broadcast({ type: "event", event: payload });
  }
});

function broadcast(obj) {
  const data = JSON.stringify(obj);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      try {
        client.send(data);
      } catch {
        // 单个客户端发送失败不影响其他
      }
    }
  }
}

// 启动 inbox 监听（Phase 1 事件层）
const watcher = startWatcher(ROOT, bus);

// 预热连接器缓存：gh CLI 冷启动约 1~4 秒，放后台跑，避免首屏健康检测等待
setTimeout(() => {
  try {
    listConnectorsCached(ROOT);
    console.log("[connectors] 缓存已预热");
  } catch (err) {
    console.error("[connectors] 预热失败:", err.message);
  }
}, 300);

// 通用 fs 事件规则执行器（async，支持规则配置的模型增强）：
// 遍历所有「启用中、触发器为 inbox 新文件」的规则（内置 tidy-inbox + 用户自建），
// 按 match(exts/maxGarbledScore) 匹配事件后执行动作（organize / notify）。
// 注意：eventBus.append 向订阅者传递的是「事件对象本身」，update 传递的是 {type:"event.update"}
bus.subscribe(async (payload) => {
  if (!payload || payload.type === "event.update") return; // 状态变更回传，跳过避免递归
  const evt = payload;
  if (evt.source !== "fs") return;
  if (evt.type !== "file.created") return; // 当前执行器只处理新建文件

  const ext = String(evt.payload?.ext || "").toLowerCase();
  const score = Number(evt.payload?.garbledScore || 0);

  // 一条事件可被多条规则命中：整理类动作只跑第一条成功的，避免重复产出
  let organized = false;
  let notified = false;

  for (const rule of rules.list()) {
    if (!rule.enabled) continue;
    if (rule.kind !== "event") continue;
    if (rule.trigger?.type !== "file.created") continue;
    if (!rule.match && rule.actionType !== "organize" && rule.actionType !== "notify") continue;

    // 匹配：扩展名（未配置则不限）+ 乱码分上限（未配置则不限）
    const extsOk = !rule.match?.exts || rule.match.exts.includes(ext);
    const scoreOk = typeof rule.match?.maxGarbledScore !== "number" || score <= rule.match.maxGarbledScore;
    if (!extsOk || !scoreOk) continue;

    if (rule.actionType === "organize" && !organized) {
      const model = rule.modelProfile ? resolveModelProfile(ROOT, rule.modelProfile) : null;
      if (rule.modelProfile && (!model || (!model.apiKey && model.provider !== "ollama"))) {
        // 配了模型但 key 缺失：明确标记失败原因，而不是静默降级
        bus.update(evt.id, {
          status: "failed",
          payload: { ...evt.payload, error: `模型档位 ${rule.modelProfile} 的 API key 未配置`, rule: rule.id }
        });
        console.log(`[rule:${rule.id}] 跳过 ${evt.path}: 模型 key 缺失`);
        continue;
      }
      const result = await organizeFile(ROOT, evt.path, { model });
      if (result.ok) {
        organized = true;
        bus.update(evt.id, {
          status: "done",
          notify: "success",
          payload: {
            ...evt.payload,
            output: result.outPath,
            rule: rule.id,
            enhanced: result.enhanced ? rule.modelProfile : undefined
          }
        });
        console.log(`[rule:${rule.id}] ${evt.path} -> ${result.outPath}${result.enhanced ? " (模型增强)" : ""}`);
      } else {
        bus.update(evt.id, {
          status: "failed",
          notify: "failed",
          payload: { ...evt.payload, error: result.reason, rule: rule.id }
        });
        console.log(`[rule:${rule.id}] 跳过 ${evt.path}: ${result.reason}`);
      }
    } else if (rule.actionType === "notify" && !notified) {
      notified = true;
      // notify 动作：标记已通知（面板可见 + 统计计数），邮件真实发送在通知通道接入后补
      bus.update(evt.id, {
        status: "done",
        notify: "success",
        payload: { ...evt.payload, notified: true, rule: rule.id }
      });
      console.log(`[rule:${rule.id}] ${evt.path} 已标记通知`);
    }
  }
});

// 优雅关闭：断开监听与连接，避免残留句柄
async function shutdown() {
  console.log("[core] 正在关闭...");
  try {
    await watcher.close();
  } catch {
    // 忽略
  }
  for (const client of wss.clients) client.terminate();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
