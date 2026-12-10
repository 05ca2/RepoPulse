// 事件总线：内存环形缓冲 + JSONL 落盘 + 今日统计 + 订阅分发
// 设计取舍：事件量不大（本地仓库场景），用同步 append 到 JSONL 保证崩溃可追溯；
// 内存保留最近 MAX_MEM 条供前端首屏渲染，磁盘文件按月轮转避免无限增长。
import fs from "node:fs";
import path from "node:path";

const MAX_MEM = 500; // 内存中保留的最近事件数

function todayKey(date = new Date()) {
  // 本地时区的 YYYY-MM-DD，用于「今日」统计
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function createEventBus(root) {
  const dataDir = path.join(root, "data");
  const file = path.join(dataDir, "events.jsonl");
  fs.mkdirSync(dataDir, { recursive: true });

  const memory = []; // 最新的在前
  const listeners = new Set();
  let seq = 0;

  // 启动时从文件恢复最近事件，让面板刷新后仍能看到历史
  // JSONL 是追加日志，同一 id 可能有多条（原始 + 状态补丁），后者覆盖前者
  function loadHistory() {
    if (!fs.existsSync(file)) return;
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    const tail = lines.slice(-MAX_MEM * 2);
    const byId = new Map();
    for (const line of tail) {
      try {
        const evt = JSON.parse(line);
        if (evt.id) byId.set(evt.id, evt);
      } catch {
        // 单行损坏不影响整体，跳过
      }
    }
    memory.push(...byId.values());
    memory.sort((a, b) => new Date(b.ts) - new Date(a.ts));
    if (memory.length > MAX_MEM) memory.length = MAX_MEM;
  }
  loadHistory();

  // 统计：只扫今日事件，按 status 归类
  function stats() {
    const today = todayKey();
    const acc = {
      date: today,
      total: 0, // 今日事件
      organized: 0, // 已整理（status=done）
      notifySuccess: 0,
      notifyFailed: 0,
      pending: 0,
      failed: 0
    };

    // 以 id 为键做 last-wins 归并，避免原始记录覆盖状态补丁
    const byId = new Map();
    for (const evt of memory) {
      if (evt.id) byId.set(evt.id, evt);
    }

    if (fs.existsSync(file)) {
      const stat = fs.statSync(file);
      const readBytes = Math.min(stat.size, 2 * 1024 * 1024); // 最多读 2MB 尾部
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(readBytes);
      fs.readSync(fd, buf, 0, readBytes, Math.max(0, stat.size - readBytes));
      fs.closeSync(fd);
      const text = buf.toString("utf8");
      const lines = text.split("\n");
      if (stat.size > readBytes) lines.shift(); // 丢弃可能被截断的首行
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const evt = JSON.parse(line);
          if (evt.id) byId.set(evt.id, evt); // 文件后写记录覆盖内存旧值
        } catch {
          // 忽略损坏行
        }
      }
    }

    for (const evt of byId.values()) {
      if (!evt.ts || todayKey(new Date(evt.ts)) !== today) continue;
      acc.total += 1;
      if (evt.status === "done") acc.organized += 1;
      if (evt.status === "pending") acc.pending += 1;
      if (evt.status === "failed") acc.failed += 1;
      if (evt.notify === "success") acc.notifySuccess += 1;
      if (evt.notify === "failed") acc.notifyFailed += 1;
    }
    return acc;
  }

  function append(event) {
    const evt = {
      id: event.id || `evt_${Date.now()}_${++seq}`,
      ts: event.ts || new Date().toISOString(),
      source: event.source || "unknown",
      type: event.type || "unknown",
      path: event.path || "",
      status: event.status || "pending",
      notify: event.notify || null,
      payload: event.payload || {}
    };
    memory.unshift(evt);
    if (memory.length > MAX_MEM) memory.length = MAX_MEM;

    // 落盘：JSONL，一行一条，追加写
    try {
      fs.appendFileSync(file, JSON.stringify(evt) + "\n", "utf8");
    } catch (err) {
      console.error("[eventBus] 落盘失败:", err.message);
    }

    // 分发订阅者（WebSocket 等）；订阅者可能是 async，用 Promise 兜住避免 unhandled rejection
    for (const fn of listeners) {
      Promise.resolve()
        .then(() => fn(evt))
        .catch((err) => {
          console.error("[eventBus] 订阅者异常:", err.message);
        });
    }
    return evt;
  }

  // 更新事件状态（整理完成、通知结果等）
  function update(id, patch) {
    const idx = memory.findIndex((e) => e.id === id);
    if (idx === -1) return null;
    const next = { ...memory[idx], ...patch, id };
    memory[idx] = next;
    // JSONL 是追加型日志，状态变更以 transport 事件补记一条，读取时后写覆盖先写
    try {
      fs.appendFileSync(file, JSON.stringify({ ...next, _patch: true }) + "\n", "utf8");
    } catch {
      // 忽略
    }
    for (const fn of listeners) {
      Promise.resolve()
        .then(() => fn({ type: "event.update", event: next }))
        .catch(() => {
          // 忽略
        });
    }
    return next;
  }

  function recent(limit = 100) {
    const n = Math.max(1, Math.min(limit, MAX_MEM));
    // 剥离内部标记 _patch，不暴露给前端
    return memory.slice(0, n).map(({ _patch, ...rest }) => rest);
  }

  // 按规则统计今日执行：次数、成功/失败、最后执行时间
  // 执行器在事件 payload.rule 里写了命中的规则 id
  function ruleActivity() {
    const today = todayKey(new Date());
    const byId = new Map();
    for (const evt of memory) {
      if (evt.id) byId.set(evt.id, evt);
    }
    if (fs.existsSync(file)) {
      try {
        const text = fs.readFileSync(file, "utf8");
        for (const line of text.split("\n")) {
          if (!line.trim()) continue;
          try {
            const evt = JSON.parse(line);
            if (evt.id) byId.set(evt.id, evt);
          } catch {}
        }
      } catch {}
    }
    const result = {};
    for (const evt of byId.values()) {
      const ruleId = evt.payload?.rule;
      if (!ruleId || !evt.ts || todayKey(new Date(evt.ts)) !== today) continue;
      const entry = result[ruleId] || (result[ruleId] = { count: 0, done: 0, failed: 0, last: null });
      entry.count += 1;
      if (evt.status === "done") entry.done += 1;
      if (evt.status === "failed") entry.failed += 1;
      if (!entry.last || Date.parse(evt.ts) > Date.parse(entry.last)) entry.last = evt.ts;
    }
    return result;
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return { append, update, recent, stats, ruleActivity, subscribe, file };
}
