// 核心服务入口：提供 HTTP API、WebSocket 事件推送与本地面板静态托管
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createRouter } from "./core/http.js";
import { listConnectors } from "./connectors/index.js";
import { createAuth, COOKIE_NAME, ADMIN_EMAIL } from "./core/auth.js";
import { createFeedbackStore } from "./core/feedback.js";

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
  ctx.json(ctx.res, 200, { name: "RepoPulse", version: "0.1.0", phase: 0 });
});

// 连接器状态列表（不返回任何密钥）
router.get("/api/connectors", (ctx) => {
  ctx.json(ctx.res, 200, { connectors: listConnectors(ROOT) });
});

// 连接仓库：用 gh CLI 打开浏览器认证（仅 GitHub）
router.post("/api/connectors/:id/connect", (ctx) => {
  if (ctx.params.id !== "github") {
    ctx.json(ctx.res, 400, { ok: false, error: "该连接器暂不支持一键连接" });
    return;
  }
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
wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "hello", ts: new Date().toISOString() }));
});
