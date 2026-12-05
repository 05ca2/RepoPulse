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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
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

// 通用登录校验：返回会话或 null（事件/规则/健康属于本地数据，需登录）
function requireLogin(ctx) {
  return auth.sessionUser(ctx.cookies[COOKIE_NAME]);
}

// 设置会话 Cookie（HttpOnly 防止 XSS 窃取）
function setSessionCookie(res, token) {
  res.setHeader("Set-Cookie", COOKIE_NAME + "=" + encodeURIComponent(token) + "; Path=/; HttpOnly; SameSite=Lax");
}

// ===== 认证 API =====
router.post("/api/auth/register", (ctx) => {
  const { email, password, purpose } = ctx.body || {};
  const result = auth.register({ email, password, purpose });
  if (!result.ok) { ctx.json(ctx.res, 400, result); return; }
  // 注册成功后自动登录，创建会话
  const session = auth.login(email, password);
  setSessionCookie(ctx.res, session.token);
  ctx.json(ctx.res, 200, { ok: true, user: result.user, token: session.token });
});

router.post("/api/auth/login", (ctx) => {
  const { email, password } = ctx.body || {};
  const result = auth.login(email, password);
  if (!result.ok) { ctx.json(ctx.res, 401, result); return; }
  setSessionCookie(ctx.res, result.token);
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

router.post("/api/rules/:id/toggle", (ctx) => {
  const user = requireLogin(ctx);
  if (!user) { ctx.json(ctx.res, 401, { ok: false, error: "未登录" }); return; }
  if (user.frozen) { ctx.json(ctx.res, 403, { ok: false, error: "账户已冻结" }); return; }
  const result = rules.toggle(ctx.params.id, ctx.body?.enabled !== false);
  ctx.json(ctx.res, result.ok ? 200 : 404, result);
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
  const result = organizeFile(ROOT, evt.path);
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

// 自动整理：规则 tidy-inbox 启用时，新文件事件直接走确定性整理
// 注意：eventBus.append 向订阅者传递的是「事件对象本身」，update 传递的是 {type:"event.update"}
bus.subscribe((payload) => {
  if (!payload || payload.type === "event.update") return; // 状态变更回传，跳过避免递归
  const evt = payload;
  if (evt.source !== "fs") return;

  const tidyRule = rules.list().find((r) => r.id === "tidy-inbox");
  if (!tidyRule || !tidyRule.enabled) return;

  // 命中条件：扩展名为文本类型，且乱码评分低于阈值
  const ext = String(evt.payload?.ext || "");
  const allowed = [".txt", ".tmp", ".md", ".log"];
  if (!allowed.includes(ext)) return;
  if (Number(evt.payload?.garbledScore || 0) > 0.6) return;

  const result = organizeFile(ROOT, evt.path);
  if (result.ok) {
    bus.update(evt.id, { status: "done", notify: "success", payload: { ...evt.payload, output: result.outPath } });
    console.log(`[organizer] ${evt.path} -> ${result.outPath}`);
  } else {
    bus.update(evt.id, { status: "failed", notify: "failed", payload: { ...evt.payload, error: result.reason } });
    console.log(`[organizer] 跳过 ${evt.path}: ${result.reason}`);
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
