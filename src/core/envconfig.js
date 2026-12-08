// 连接配置：把 .env 凭证管理收进应用界面
// 读取只返回「是否已配置 + 脱敏预览」，绝不回显 secret 全文；
// 写入按 KEY 原地更新对应行（保留注释与其他键），新键追加到末尾。
// 写入用直接覆盖（rename 覆盖在本机可能 EPERM，见 auth.js 同因）。
import fs from "node:fs";
import path from "node:path";

// 界面里可配置的键：label / secret(是否脱敏) / placeholder / 所属连接器分组
export const ENV_FIELDS = [
  { key: "OBSIDIAN_VAULT_PATH", group: "obsidian", label: "Obsidian 库路径", secret: false, placeholder: "C:\\Users\\你\\Documents\\我的库" },
  { key: "OBSIDIAN_API_KEY", group: "obsidian", label: "Local REST API Key（可选，写回用）", secret: true, placeholder: "在 Obsidian Local REST API 插件里查看" },
  { key: "SMTP_URL", group: "mail", label: "SMTP 地址", secret: true, placeholder: "smtp://授权码@smtp.qq.com:465" },
  { key: "MAIL_FROM", group: "mail", label: "发件人邮箱", secret: false, placeholder: "you@qq.com" },
  { key: "MAIL_TO", group: "mail", label: "收件人邮箱", secret: false, placeholder: "you@qq.com" },
  { key: "NOTION_TOKEN", group: "notion", label: "Notion Integration Token", secret: true, placeholder: "ntn_... 或 secret_..." },
  { key: "NOTION_WEBHOOK_SECRET", group: "notion", label: "Notion Webhook Secret（可选）", secret: true, placeholder: "Webhook 验签密钥" },
  { key: "OPENAI_API_KEY", group: "models", label: "OpenAI API Key（模型 fast 档）", secret: true, placeholder: "sk-..." },
  { key: "ANTHROPIC_API_KEY", group: "models", label: "Anthropic API Key（模型 strong 档）", secret: true, placeholder: "sk-ant-..." },
  { key: "GITHUB_TOKEN", group: "github", label: "GitHub Token（Webhook 用，可选）", secret: true, placeholder: "ghp_... 或留空（gh CLI 已登录则不需要）" }
];

function envPath(root) {
  return path.join(root, ".env");
}

function maskValue(value) {
  if (!value) return "";
  if (value.length <= 4) return "••••";
  return "••••" + value.slice(-4);
}

// 供其它模块（模型档位等）复用的通用脱敏函数
export const mask = maskValue;

function parseEnv(text) {
  const map = new Map(); // key -> value（同 key 后出现的覆盖前面的）
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    map.set(m[1], m[2].replace(/^["']|["']$/g, ""));
  }
  return map;
}

// 状态视图：每个字段的配置状态（登录可见，secret 只给脱敏预览）
export function describeEnvFields(root) {
  const file = envPath(root);
  let values = new Map();
  let exists = false;
  try {
    values = parseEnv(fs.readFileSync(file, "utf8"));
    exists = true;
  } catch {
    // .env 不存在 = 全部未配置
  }
  return {
    envFileExists: exists,
    fields: ENV_FIELDS.map((f) => {
      const raw = values.get(f.key) || "";
      return {
        key: f.key,
        group: f.group,
        label: f.label,
        secret: f.secret,
        placeholder: f.placeholder,
        configured: Boolean(raw),
        preview: f.secret ? maskValue(raw) : raw
      };
    })
  };
}

// 写入 .env 指定键：原地替换对应行，保留其他内容与注释
export function writeEnvKeys(root, updates) {
  const file = envPath(root);
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // 不存在则从零创建
    text = "# RepoPulse 环境变量（由应用内「连接配置」生成）\n";
  }

  const updated = [];
  const added = [];
  const lines = text.split("\n");
  const pending = new Map(Object.entries(updates));

  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!m) continue;
    const key = m[1];
    if (!pending.has(key)) continue;
    const value = String(pending.get(key) ?? "");
    lines[i] = `${key}=${value}`;
    pending.delete(key);
    updated.push(key);
  }

  // 不存在的键追加
  for (const [key, value] of pending) {
    if (lines[lines.length - 1] === "") lines.pop(); // 去掉末尾空行再追加
    lines.push(`${key}=${String(value ?? "")}`);
    lines.push("");
    added.push(key);
  }

  try {
    fs.writeFileSync(file, lines.join("\n"), "utf8"); // 直接覆盖写（不用 tmp+rename）
    // 同步当前进程环境：用户改完 key 不用重启服务就能生效
    for (const [key, value] of Object.entries(updates)) {
      process.env[key] = String(value ?? "");
    }
    return { ok: true, updated, added };
  } catch (err) {
    return { ok: false, error: `写入 .env 失败：${err.message}` };
  }
}

// 连接器启用开关：存 data/connector-state.json，覆盖 connectors.yaml 里的 enabled
export function readConnectorState(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "data", "connector-state.json"), "utf8"));
  } catch {
    return {};
  }
}

export function setConnectorEnabled(root, id, enabled) {
  const file = path.join(root, "data", "connector-state.json");
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    state = {};
  }
  state[id] = Boolean(enabled);
  try {
    fs.writeFileSync(file, JSON.stringify(state, null, 2), "utf8");
    return { ok: true, id, enabled: Boolean(enabled) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
