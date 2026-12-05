// 健康检测：核心自身、独立网关、各连接器
// 每次请求现场探测（不缓存），因为用户点「刷新」时期望看到真实状态。
import fs from "node:fs";
import path from "node:path";
import { listConnectorsCached } from "../connectors/index.js";

const GATEWAY_PORT = Number(process.env.GATEWAY_PORT || 8787);
const PROBE_TIMEOUT = 1500;

function nowMs() {
  return Number(process.hrtime.bigint() / 1000000n);
}

async function probeHttp(url) {
  const t0 = nowMs();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT) });
    const latencyMs = nowMs() - t0;
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}`, latencyMs };
    const body = await res.json().catch(() => ({}));
    return { ok: true, detail: body.role ? `role=${body.role}` : "ok", latencyMs };
  } catch (err) {
    return {
      ok: false,
      detail: err.name === "TimeoutError" ? "超时无响应" : err.message,
      latencyMs: nowMs() - t0
    };
  }
}

export async function checkHealth(root) {
  const checks = [];

  // 核心服务：能执行到这里说明自身健康，附带内存占用
  const memMB = Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1));
  checks.push({
    id: "core",
    name: "核心服务",
    ok: true,
    detail: `127.0.0.1:${process.env.CORE_PORT || 3000} · ${memMB} MB`,
    latencyMs: 0
  });

  // 独立网关
  const gw = await probeHttp(`http://127.0.0.1:${GATEWAY_PORT}/health`);
  checks.push({
    id: "gateway",
    name: "独立网关",
    ok: gw.ok,
    detail: gw.ok ? `127.0.0.1:${GATEWAY_PORT} · ${gw.detail}` : gw.detail,
    latencyMs: gw.latencyMs
  });

  // 事件总线文件可写性（落盘通道是否正常）
  // 用追加打开+关闭探测，不创建/删除临时文件（避免触发系统回收站/杀软策略）
  try {
    const dataDir = path.join(root, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    const eventsFile = path.join(dataDir, "events.jsonl");
    const fd = fs.openSync(eventsFile, "a");
    fs.closeSync(fd);
    const sizeMB = Number((fs.statSync(eventsFile).size / 1024 / 1024).toFixed(2));
    checks.push({ id: "storage", name: "事件落盘", ok: true, detail: `data/events.jsonl 可写 · ${sizeMB} MB`, latencyMs: 0 });
  } catch (err) {
    checks.push({ id: "storage", name: "事件落盘", ok: false, detail: err.message, latencyMs: 0 });
  }

  // 连接器：逐个汇总，只报在线/离线数量与离线的名字（走缓存，避免 gh 冷启动阻塞）
  const connectors = listConnectorsCached(root);
  const online = connectors.filter((c) => c.ok);
  const offline = connectors.filter((c) => !c.ok);
  checks.push({
    id: "connectors",
    name: "数据连接器",
    ok: online.length > 0,
    detail:
      `${online.length}/${connectors.length} 在线` +
      (offline.length ? ` · 离线：${offline.map((c) => c.name).join("、")}` : ""),
    latencyMs: 0
  });

  const allOk = checks.every((c) => c.ok);
  return {
    ok: allOk,
    checkedAt: new Date().toISOString(),
    checks
  };
}
