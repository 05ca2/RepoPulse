// Phase 0 验收测试：核心服务与独立网关的健康检查接口
import { test } from "node:test";
import assert from "node:assert/strict";

const CORE = process.env.CORE_BASE_URL || "http://127.0.0.1:3000";
const GATEWAY = process.env.GATEWAY_BASE_URL || "http://127.0.0.1:8787";

test("core /health returns ok", async () => {
  const res = await fetch(CORE + "/health");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok" });
});

test("gateway /health returns ok with role", async () => {
  const res = await fetch(GATEWAY + "/health");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.equal(body.role, "gateway");
});

test("gateway status exposes upstream and routes", async () => {
  const res = await fetch(GATEWAY + "/api/gateway/status");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.upstream, "http://127.0.0.1:3000");
  assert.ok(Array.isArray(body.routes));
  assert.ok(body.routes.includes("/webhooks/github"));
});
