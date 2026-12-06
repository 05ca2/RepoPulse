// 端到端登录测试：headless Edge + CDP，模拟真实用户在登录页输入并提交
// 验证 writeJson 修复后，浏览器完整登录流程可走通（含会话写入与页面跳转）
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 9334;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
];

async function fetchJson(u) {
  const res = await fetch(u);
  return res.json();
}

async function main() {
  const edge = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
  if (!edge) throw new Error("未找到 Edge");
  const profile = path.join(ROOT, "data", ".shot-profile");
  fs.mkdirSync(profile, { recursive: true });

  const child = spawn(edge, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--window-size=1200,900"
  ], { stdio: "ignore" });

  let version = null;
  for (let i = 0; i < 40; i += 1) {
    try { version = await fetchJson(`http://127.0.0.1:${PORT}/json/version`); break; }
    catch { await sleep(250); }
  }
  if (!version) throw new Error("调试端口未就绪");

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });

  let seq = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") {
      consoleErrors.push(msg.params?.exceptionDetails?.exception?.description || "exception");
    }
  });

  const send = (method, params = {}, sessionId) => {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  };

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  await send("Runtime.enable", {}, sessionId);

  // 每次测试前清掉旧 cookie，模拟全新登录
  await send("Network.enable", {}, sessionId);
  await send("Network.clearBrowserCookies", {}, sessionId);

  await send("Page.navigate", { url: "http://127.0.0.1:3000/login.html" }, sessionId);
  await sleep(1200);

  // 模拟用户输入并点击登录
  const fillAndSubmit = `
    (async () => {
      const email = document.getElementById("login-email");
      const pass = document.getElementById("login-password");
      const btn = document.querySelector("#login-form button[type=submit]");
      if (!email || !pass || !btn) return "elements missing: " + !!email + !!pass + !!btn;
      email.value = "freshpinapple20120518@outlook.com";
      pass.value = "Admin@123456";
      email.dispatchEvent(new Event("input", { bubbles: true }));
      pass.dispatchEvent(new Event("input", { bubbles: true }));
      btn.click();
      return "submitted";
    })()
  `;
  const r1 = await send("Runtime.evaluate", { expression: fillAndSubmit, awaitPromise: true, returnByValue: true }, sessionId);
  console.log("提交:", r1.result?.value);

  await sleep(2500); // 等登录请求 + 跳转

  const r2 = await send("Runtime.evaluate", { expression: `JSON.stringify({ path: location.pathname, hash: location.hash })`, returnByValue: true }, sessionId);
  const loc = JSON.parse(r2.result?.value || "{}");
  console.log("跳转结果:", JSON.stringify(loc));

  const r3 = await send("Runtime.evaluate", {
    expression: `document.getElementById("message")?.textContent || "(无错误信息)"`,
    returnByValue: true
  }, sessionId);
  console.log("页面错误信息:", r3.result?.value);

  const pass = loc.path === "/" || loc.path === "/index.html";
  console.log(pass ? "✅ E2E 登录通过：已进入主面板" : "❌ E2E 登录失败：未跳转到主面板");
  if (consoleErrors.length) {
    console.log("页面异常:");
    for (const e of consoleErrors.slice(0, 3)) console.log(" -", String(e).split("\n")[0]);
  }

  ws.close();
  child.kill();
  process.exit(pass ? 0 : 1);
}

main().catch((err) => {
  console.error("E2E 测试异常:", err.message);
  process.exit(1);
});
