// 生成 exe 图标：favicon.svg → 256px PNG（headless Edge 渲染）→ PNG-in-ICO
// 用法：node scripts/make-icon.js   （需服务在 3000 端口，或无需服务——用 data URL 渲染）
// ICO 格式（PNG 压缩，Vista+ 支持）：ICONDIR(6) + ICONDIRENTRY(16) + PNG bytes
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 9335;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
];

function buildIco(pngBuffer) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // count

  const entry = Buffer.alloc(16);
  entry.writeUInt8(0, 0); // width 256 -> 0
  entry.writeUInt8(0, 1); // height 256 -> 0
  entry.writeUInt8(0, 2); // palette colors
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // color planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(pngBuffer.length, 8); // data size
  entry.writeUInt32LE(22, 12); // data offset (6 + 16)

  return Buffer.concat([header, entry, pngBuffer]);
}

async function main() {
  const svgPath = path.join(ROOT, "src", "ui", "favicon.svg");
  const svg = fs.readFileSync(svgPath, "utf8");
  const dataUrl = "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
  const html =
    "<html><body style='margin:0;width:256px;height:256px;'>" +
    "<img src='" + dataUrl + "' width='256' height='256' style='display:block;image-rendering:auto;'>" +
    "</body></html>";

  const edge = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
  if (!edge) throw new Error("未找到 Edge");
  const profile = path.join(ROOT, "data", ".shot-profile");
  fs.mkdirSync(profile, { recursive: true });

  const child = spawn(edge, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--window-size=300,300"
  ], { stdio: "ignore" });

  let version = null;
  for (let i = 0; i < 40; i += 1) {
    try {
      version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      break;
    } catch {
      await sleep(250);
    }
  }
  if (!version) throw new Error("调试端口未就绪");

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });

  let seq = 0;
  const pending = new Map();
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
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
  await send("Emulation.setDeviceMetricsOverride", {
    width: 256, height: 256, deviceScaleFactor: 1, mobile: false
  }, sessionId);

  await send("Page.navigate", { url: "data:text/html;base64," + Buffer.from(html).toString("base64") }, sessionId);
  await sleep(1500);

  const { data } = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 256, height: 256, scale: 1 } }, sessionId);
  const png = Buffer.from(data, "base64");
  ws.close();
  child.kill();

  const ico = buildIco(png);
  const out = path.join(ROOT, "desktop", "app.ico");
  fs.writeFileSync(out, ico);
  console.log(`ico -> ${out} (${ico.length} bytes, png ${png.length})`);
  process.exit(0);
}

main().catch((err) => {
  console.error("图标生成失败:", err.message);
  process.exit(1);
});
