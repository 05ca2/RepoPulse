// 本地渲染验证脚本：用 Edge headless + CDP 注入会话 cookie 后截图
// 用途：验证需登录的面板真实渲染效果（headless --screenshot 无法携带 cookie）
// 用法：node scripts/shot.js <输出文件> [url] [theme]
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const outFile = path.resolve(process.argv[2] || path.join(ROOT, "data", "shot.png"));
const url = process.argv[3] || "http://127.0.0.1:3000/";
const theme = process.argv[4] || "";

// 从本地会话库取一个有效 token（仅本地调试脚本使用，不会进入生产代码）
function pickToken() {
  const sessionsPath = path.join(ROOT, "data", "sessions.json");
  const sessions = JSON.parse(fs.readFileSync(sessionsPath, "utf8"));
  const tokens = Object.keys(sessions);
  if (!tokens.length) throw new Error("没有可用会话，请先登录一次");
  return tokens[tokens.length - 1];
}

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
];

function findEdge() {
  for (const p of EDGE_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("未找到 Edge");
}

const PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(u) {
  const res = await fetch(u);
  return res.json();
}

async function main() {
  const edge = findEdge();
  const profile = path.join(ROOT, "data", ".shot-profile");
  fs.mkdirSync(profile, { recursive: true });

  const child = spawn(
    edge,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      "--window-size=1700,1100"
    ],
    { stdio: "ignore" }
  );

  // 等待调试端口就绪
  let version = null;
  for (let i = 0; i < 40; i += 1) {
    try {
      version = await fetchJson(`http://127.0.0.1:${PORT}/json/version`);
      break;
    } catch {
      await sleep(250);
    }
  }
  if (!version) throw new Error("Edge 调试端口未就绪");

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });

  let seq = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params?.exceptionDetails;
      consoleErrors.push(d?.exception?.description || d?.text || "unknown exception");
    }
    if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
      consoleErrors.push(
        (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ")
      );
    }
  });

  function send(method, params = {}, sessionId) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  // 新建目标页
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });

  await send("Page.enable", {}, sessionId);
  await send("Network.enable", {}, sessionId);
  await send("Runtime.enable", {}, sessionId);
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1700,
    height: 1100,
    deviceScaleFactor: 1,
    mobile: false
  }, sessionId);

  // 注入会话 cookie（HttpOnly 也能通过 CDP 设置）
  // 第 6 个参数传 nocookie 时跳过注入，用于截登录页等未登录界面
  const noCookie = process.argv[6] === "nocookie";
  if (!noCookie) {
    const token = pickToken();
    await send("Network.setCookie", {
      name: "rp_session",
      value: token,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true
    }, sessionId);
  } else {
    await send("Network.clearBrowserCookies", {}, sessionId);
  }

  const target = theme ? `${url}${url.includes("?") ? "&" : "?"}theme=${theme}` : url;
  await send("Page.navigate", { url: target }, sessionId);
  await sleep(5000); // 等首屏 fetch 与 WS 完成

  // 诊断：读出健康卡片当前内容，确认是否被真实数据填充
  const probe = await send(
    "Runtime.evaluate",
    {
      expression: `JSON.stringify({
        health: (document.getElementById('connector-health')||{}).innerText || '',
        rules: document.querySelectorAll('.rule-check').length,
        events: document.querySelectorAll('.event-row').length,
        stats: ['stat-events','stat-organized','stat-notify-ok','stat-failed'].map(id => (document.getElementById(id)||{}).textContent || '')
      })`,
      returnByValue: true
    },
    sessionId
  );
  console.log("诊断:", probe.result?.value);

  const { data } = await send("Page.captureScreenshot", { format: "png" }, sessionId);
  fs.writeFileSync(outFile, Buffer.from(data, "base64"));

  if (consoleErrors.length) {
    console.log("控制台错误:");
    for (const e of consoleErrors.slice(0, 5)) console.log(" -", e.split("\n")[0]);
  }

  ws.close();
  child.kill();
  console.log(`screenshot -> ${outFile} (${fs.statSync(outFile).size} bytes)`);
  process.exit(0);
}

main().catch((err) => {
  console.error("截图失败:", err.message);
  process.exit(1);
});
