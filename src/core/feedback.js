// 反馈模块：本地 JSON 存储，记录提交人、类型、内容、时间与处理状态
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const FEEDBACK_FILE = "feedback.json";

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  const text = JSON.stringify(data, null, 2);
  try {
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, text, "utf8");
    try {
      fs.renameSync(tmp, file); // 原子替换（首选）
    } catch {
      // rename 覆盖可能被系统拒绝（EPERM），回退直接覆盖写入
      fs.writeFileSync(file, text, "utf8");
      try {
        fs.unlinkSync(tmp);
      } catch {
        // 忽略
      }
    }
  } catch {
    fs.writeFileSync(file, text, "utf8");
  }
}

export function createFeedbackStore(ROOT) {
  const dataDir = path.join(ROOT, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, FEEDBACK_FILE);
  let items = readJson(file, []);

  function persist() { writeJson(file, items); }

  function add(user, { type, content, fromFrozen }) {
    if (!content || !String(content).trim()) return { ok: false, error: "反馈内容不能为空" };
    const item = {
      id: "fb_" + crypto.randomUUID(),
      userId: user.id,
      userEmail: user.email,
      userName: user.email.split("@")[0],
      role: user.role,
      type: String(type || "suggestion").slice(0, 40),
      content: String(content).slice(0, 4000),
      fromFrozen: Boolean(fromFrozen),
      status: "open",
      createdAt: new Date().toISOString()
    };
    items.push(item);
    persist();
    return { ok: true, item };
  }

  function list() {
    return items.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  function listByUser(userId) {
    return list().filter((item) => item.userId === userId);
  }

  function setStatus(id, status) {
    const item = items.find((f) => f.id === id);
    if (!item) return { ok: false, error: "反馈不存在" };
    item.status = String(status).slice(0, 20);
    persist();
    return { ok: true, item };
  }

  return { add, list, listByUser, setStatus };
}
