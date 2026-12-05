// inbox 文件监听：chokidar 监听 inbox/ 下所有文件变化，产出标准化事件
// 只在文件写入稳定后触发（awaitWriteFinish），避免半截文件被整理。
import fs from "node:fs";
import path from "node:path";
import chokidar from "chokidar";

// 乱码评分：0 表示干净文本，1 表示严重乱码/二进制
// 策略：尝试严格 UTF-8 解码；统计控制字符与替换字符占比。
export function garbledScore(buffer) {
  if (!buffer || buffer.length === 0) return 0;
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));

  let bad = 0;
  for (const byte of sample) {
    // 控制字符（允许 \t \n \r）视为异常
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20) || byte === 0x7f) bad += 1;
  }

  let replacement = 0;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(sample);
    replacement = (text.match(/\uFFFD/g) || []).length;
  } catch {
    // 严格解码失败 → 大概率是 GBK/二进制内容被当 UTF-8 读
    bad = Math.max(bad, Math.ceil(sample.length * 0.35));
  }

  const ratio = (bad + replacement) / sample.length;
  return Math.max(0, Math.min(1, Number(ratio.toFixed(3))));
}

function readHead(filePath, maxBytes = 8192) {
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(maxBytes);
    const n = fs.readSync(fd, buf, 0, maxBytes, 0);
    fs.closeSync(fd);
    return buf.subarray(0, n);
  } catch {
    return Buffer.alloc(0);
  }
}

/**
 * 启动 inbox 监听
 * @param {string} root 项目根目录
 * @param {object} bus 事件总线
 * @returns {{ close: () => Promise<void> }}
 */
export function startWatcher(root, bus) {
  const inbox = path.join(root, "inbox");
  fs.mkdirSync(inbox, { recursive: true });

  const watcher = chokidar.watch(inbox, {
    ignoreInitial: true, // 启动时已有文件不算新事件
    persistent: true,
    depth: 3,
    awaitWriteFinish: { stabilityThreshold: 800, pollInterval: 100 },
    ignored: [
      /(^|[\\/])\../, // 点开头（.gitkeep / .obsidian 等）
      "**/*.crdownload",
      "**/*.part",
      "**/*.tmp~"
    ]
  });

  const SKIP_EXT = new Set([".crdownload", ".part", ".swp", ".lock"]);

  function emit(filePath, type) {
    const rel = path.relative(root, filePath).split(path.sep).join("/");
    const ext = path.extname(filePath).toLowerCase();
    if (SKIP_EXT.has(ext)) return;

    let size = 0;
    try {
      size = fs.statSync(filePath).size;
    } catch {
      return;
    }
    if (size === 0) return; // 空文件不产生事件

    const head = readHead(filePath);
    const score = garbledScore(head);

    bus.append({
      source: "fs",
      type,
      path: rel,
      status: "pending",
      payload: {
        ext,
        size,
        garbledScore: score,
        name: path.basename(filePath)
      }
    });
  }

  watcher.on("add", (filePath) => emit(filePath, "file.created"));
  watcher.on("change", (filePath) => emit(filePath, "file.changed"));
  watcher.on("error", (err) => console.error("[watcher] 监听异常:", err.message));

  // 就绪后打印，方便开发者确认监听已生效
  watcher.on("ready", () => {
    console.log(`[watcher] 监听 ${path.relative(root, inbox)}/ 已就绪`);
  });

  return {
    async close() {
      await watcher.close();
    }
  };
}
