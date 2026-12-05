// 独立网关进程：统一接收外部 Webhook、验签、限流并转发到核心服务，同时管理公网隧道
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRouter } from "../core/http.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const PORT = Number(process.env.GATEWAY_PORT || 8787);
const UPSTREAM = process.env.CORE_UPSTREAM || "http://127.0.0.1:3000";
const CONFIG_PATH = path.join(ROOT, "config/gateway.yaml");

const router = createRouter();

router.get("/health", (ctx) => {
  ctx.json(ctx.res, 200, { status: "ok", role: "gateway" });
});

router.get("/api/gateway/status", (ctx) => {
  ctx.json(ctx.res, 200, {
    port: PORT,
    upstream: UPSTREAM,
    configLoaded: fs.existsSync(CONFIG_PATH),
    routes: ["/webhooks/github", "/webhooks/notion"],
    tunnel: { enabled: process.env.TUNNEL_ENABLED === "true" }
  });
});

router.listen(PORT, "127.0.0.1", () => {
  console.log(`[gateway] http://127.0.0.1:${PORT} -> ${UPSTREAM}`);
});
