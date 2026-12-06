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

  // 会话文件放当前用户的应用数据目录：项目 data/ 下的文件可能被安全软件/其它进程锁定，
  // 一旦写失败就会让「登录」整体失败。会话属于用户级状态，放这里也更符合 Windows 惯例。
  function resolveSessionsPath() {
    const base = process.env.LOCALAPPDATA || process.env.APPDATA;
    if (!base) return path.join(dataDir, SESSIONS_FILE);
    const dir = path.join(base, "RepoPulse");
    try {
      fs.mkdirSync(dir, { recursive: true });
      return path.join(dir, SESSIONS_FILE);
    } catch {
      return path.join(dataDir, SESSIONS_FILE); // 建不了目录就回退项目内
    }
  }
  const sessionsPath = resolveSessionsPath();

  let users = readJson(usersPath, []);
  let sessions = readJson(sessionsPath, {}); // token -> { userId, createdAt, expiresAt }
  // 首次使用新位置：把项目内的旧会话迁移过来（只读旧文件，不删除）
  if (Object.keys(sessions).length === 0 && sessionsPath !== path.join(dataDir, SESSIONS_FILE)) {
    const legacy = readJson(path.join(dataDir, SESSIONS_FILE), {});
    if (legacy && Object.keys(legacy).length) {
      sessions = legacy;
      try {
        writeJson(sessionsPath, sessions);
      } catch {
        // 迁移失败不阻断启动
      }
    }
  }

  function persistUsers() { writeJson(usersPath, users); }
  // 会话落盘失败只记警告：内存里的会话依然有效，不能因此让登录失败
  function persistSessions() {
    try {
      writeJson(sessionsPath, sessions);
      return true;
    } catch (err) {
      console.warn(`[auth] 会话落盘失败（本次仍可登录，重启后需重新登录）: ${err.message}`);
      return false;
    }
  }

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
      displayName: u.displayName || "",
      avatar: u.avatarExt ? `/api/avatars/${u.id}?v=${u.avatarMtime || 0}` : null,
      purpose: u.purpose || null,
      createdAt: u.createdAt
    };
  }

  // ===== 账户设置：改密码 / 昵称 / 头像 =====
  function changePassword(userId, oldPassword, newPassword) {
    const user = users.find((u) => u.id === userId);
    if (!user) return { ok: false, error: "用户不存在" };
    if (!verifyPassword(user, oldPassword || "")) {
      return { ok: false, error: "当前密码不正确" };
    }
    if (!newPassword || String(newPassword).length < 8) {
      return { ok: false, error: "新密码至少 8 位" };
    }
    if (verifyPassword(user, newPassword)) {
      return { ok: false, error: "新密码不能与当前密码相同" };
    }
    const { hash, salt } = hashPassword(newPassword);
    user.passwordHash = hash;
    user.salt = salt;
    persistUsers();
    return { ok: true };
  }

  function updateProfile(userId, { displayName } = {}) {
    const user = users.find((u) => u.id === userId);
    if (!user) return { ok: false, error: "用户不存在" };
    if (displayName !== undefined) {
      const name = String(displayName).trim().slice(0, 30);
      user.displayName = name;
    }
    persistUsers();
    return { ok: true, user: publicUser(user) };
  }

  // 头像：前端 canvas 压缩后的 dataURL（png/jpeg/webp），落到 data/avatars/
  const AVATAR_DIR = path.join(dataDir, "avatars");
  const AVATAR_TYPES = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp" };
  const AVATAR_MAX_BYTES = 400 * 1024; // 压缩后上限，防止 users.json 之外的磁盘膨胀

  function saveAvatar(userId, dataUrl) {
    const user = users.find((u) => u.id === userId);
    if (!user) return { ok: false, error: "用户不存在" };
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
      return { ok: false, error: "图片格式不正确" };
    }
    const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
    if (!match) return { ok: false, error: "仅支持 PNG/JPG/WebP 图片" };
    const ext = AVATAR_TYPES[match[1]];
    let buffer;
    try {
      buffer = Buffer.from(match[2], "base64");
    } catch {
      return { ok: false, error: "图片数据无效" };
    }
    if (buffer.length > AVATAR_MAX_BYTES) {
      return { ok: false, error: "图片过大（压缩后仍超 400KB）" };
    }
    fs.mkdirSync(AVATAR_DIR, { recursive: true });
    // 覆盖写（不做 tmp+rename，见 writeJson 同因）；旧扩展名的文件可能残留，写入新 ext 即可
    fs.writeFileSync(path.join(AVATAR_DIR, userId + ext), buffer);
    user.avatarExt = ext;
    user.avatarMtime = Date.now();
    persistUsers();
    return { ok: true, avatar: publicUser(user).avatar };
  }

  function avatarFile(userId) {
    const user = users.find((u) => u.id === userId);
    if (!user || !user.avatarExt) return null;
    const file = path.join(AVATAR_DIR, userId + user.avatarExt);
    if (!fs.existsSync(file)) return null;
    return { file, ext: user.avatarExt };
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

  function login(email, password, options = {}) {
    const normalized = String(email || "").trim().toLowerCase();
    const user = users.find((u) => u.email.toLowerCase() === normalized);
    if (!user || !verifyPassword(user, password || "")) {
      return { ok: false, error: "邮箱或密码错误" };
    }
    // rememberDays > 0 表示勾选了「30 天内无需再次登录」：会话与 cookie 同步带有效期
    const rememberDays = Number(options.rememberDays) > 0 ? Math.min(365, Math.floor(Number(options.rememberDays))) : 0;
    const now = Date.now();
    const token = crypto.randomBytes(32).toString("hex");
    const record = { userId: user.id, createdAt: new Date(now).toISOString() };
    if (rememberDays) record.expiresAt = new Date(now + rememberDays * 86400000).toISOString();
    sessions[token] = record;
    const persisted = persistSessions();
    return {
      ok: true,
      frozen: Boolean(user.frozen),
      user: publicUser(user),
      token,
      rememberDays,
      persisted
    };
  }

  function logout(token) {
    if (token) { delete sessions[token]; persistSessions(); }
  }

  function sessionUser(token) {
    const sess = sessions[token];
    if (!sess) return null;
    // 有过期时间的会话到点即失效
    if (sess.expiresAt && Date.parse(sess.expiresAt) <= Date.now()) {
      delete sessions[token];
      persistSessions();
      return null;
    }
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
    listUsers, setFrozen, getUserById, ensureAdmin,
    changePassword, updateProfile, saveAvatar, avatarFile
  };
}
