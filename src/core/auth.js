// 用户认证模块：本地 JSON 存储、scrypt 密码哈希、会话令牌、角色与冻结管理
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const USERS_FILE = "users.json";
const SESSIONS_FILE = "sessions.json";
const COOKIE_NAME = "rp_session";
const ADMIN_EMAIL = "freshpinapple20120518@outlook.com";

export { COOKIE_NAME, ADMIN_EMAIL };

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
      // rename 覆盖已存在文件可能被系统/安全策略拒绝（EPERM），
      // 回退为直接覆盖写入：放弃原子性，保证登录等功能可用
      fs.writeFileSync(file, text, "utf8");
      try {
        fs.unlinkSync(tmp); // 清理 tmp 残留，失败不影响主流程
      } catch {
        // 忽略
      }
    }
  } catch {
    // tmp 都写不了时最后兜底：直接写目标文件
    fs.writeFileSync(file, text, "utf8");
  }
}

export function createAuth(ROOT) {
  const dataDir = path.join(ROOT, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const usersPath = path.join(dataDir, USERS_FILE);
  const sessionsPath = path.join(dataDir, SESSIONS_FILE);

  let users = readJson(usersPath, []);
  const sessions = readJson(sessionsPath, {}); // token -> { userId, createdAt }

  function persistUsers() { writeJson(usersPath, users); }
  function persistSessions() { writeJson(sessionsPath, sessions); }

  // 确保管理员账号存在：邮箱匹配即管理员，初始密码仅首次创建时设置
  function ensureAdmin() {
    const admin = users.find((u) => u.email.toLowerCase() === ADMIN_EMAIL.toLowerCase());
    if (!admin) {
      const { hash, salt } = hashPassword("Admin@123456");
      users.push({
        id: "usr_" + crypto.randomUUID(),
        email: ADMIN_EMAIL,
        passwordHash: hash,
        salt,
        role: "admin",
        frozen: false,
        purpose: { scenario: "管理员", description: "系统所有者", source: "内置" },
        createdAt: new Date().toISOString()
      });
      persistUsers();
      return true;
    }
    let changed = false;
    if (admin.role !== "admin") { admin.role = "admin"; changed = true; }
    if (admin.frozen) { admin.frozen = false; changed = true; }
    if (changed) persistUsers();
    return false;
  }

  function hashPassword(password, salt) {
    const useSalt = salt || crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(String(password), useSalt, 64).toString("hex");
    return { hash, salt: useSalt };
  }

  function verifyPassword(user, password) {
    const { hash } = hashPassword(password, user.salt);
    const a = Buffer.from(hash, "hex");
    const b = Buffer.from(user.passwordHash, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function publicUser(u) {
    return {
      id: u.id,
      email: u.email,
      role: u.role,
      frozen: Boolean(u.frozen),
      purpose: u.purpose || null,
      createdAt: u.createdAt
    };
  }

  function register({ email, password, purpose }) {
    const normalized = String(email || "").trim().toLowerCase();
    if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      return { ok: false, error: "邮箱格式不正确" };
    }
    if (!password || String(password).length < 8) {
      return { ok: false, error: "密码至少 8 位" };
    }
    if (users.some((u) => u.email.toLowerCase() === normalized)) {
      return { ok: false, error: "该邮箱已注册" };
    }
    if (!purpose || !purpose.scenario) {
      return { ok: false, error: "请填写用途问卷" };
    }
    const { hash, salt } = hashPassword(password);
    const user = {
      id: "usr_" + crypto.randomUUID(),
      email: normalized,
      passwordHash: hash,
      salt,
      role: normalized === ADMIN_EMAIL.toLowerCase() ? "admin" : "user",
      frozen: false,
      purpose: {
        scenario: String(purpose.scenario || "").slice(0, 100),
        description: String(purpose.description || "").slice(0, 1000),
        source: String(purpose.source || "").slice(0, 100)
      },
      createdAt: new Date().toISOString()
    };
    users.push(user);
    persistUsers();
    return { ok: true, user: publicUser(user) };
  }

  function login(email, password) {
    const normalized = String(email || "").trim().toLowerCase();
    const user = users.find((u) => u.email.toLowerCase() === normalized);
    if (!user || !verifyPassword(user, password || "")) {
      return { ok: false, error: "邮箱或密码错误" };
    }
    // 冻结用户也发会话令牌，但只允许提交反馈（由 requireAuth 的 frozen 标记控制）
    const token = crypto.randomBytes(32).toString("hex");
    sessions[token] = { userId: user.id, createdAt: new Date().toISOString() };
    persistSessions();
    return { ok: true, frozen: Boolean(user.frozen), user: publicUser(user), token };
  }

  function logout(token) {
    if (token) { delete sessions[token]; persistSessions(); }
  }

  function sessionUser(token) {
    const sess = sessions[token];
    if (!sess) return null;
    const user = users.find((u) => u.id === sess.userId);
    if (!user) return null;
    return publicUser(user);
  }

  function requireAuth(ctx) {
    const token = ctx.cookies[COOKIE_NAME];
    const user = sessionUser(token);
    if (!user) return null;
    if (user.frozen) return { user, frozen: true };
    return { user, frozen: false, token };
  }

  function listUsers() {
    return users.map(publicUser);
  }

  function setFrozen(userId, frozen) {
    const user = users.find((u) => u.id === userId);
    if (!user) return { ok: false, error: "用户不存在" };
    user.frozen = Boolean(frozen);
    persistUsers();
    // 冻结时清除该用户所有会话
    if (frozen) {
      for (const [token, sess] of Object.entries(sessions)) {
        if (sess.userId === userId) delete sessions[token];
      }
      persistSessions();
    }
    return { ok: true, user: publicUser(user) };
  }

  function getUserById(id) {
    const user = users.find((u) => u.id === id);
    return user ? publicUser(user) : null;
  }

  ensureAdmin();

  return {
    register, login, logout, sessionUser, requireAuth,
    listUsers, setFrozen, getUserById, ensureAdmin
  };
}
