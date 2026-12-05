// 核心服务入口：提供 HTTP API、WebSocket 事件推送与本地面板静态托管
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createRouter } from "./core/http.js";
import { listConnectors } from "./connectors/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.CORE_PORT || 3000);

// 运行时目录在首次启动即建好，后续 watcher 直接写入
for (const dir of ["inbox", "data", "data/organized", "logs"]) {
  fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
}

const router = createRouter();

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
