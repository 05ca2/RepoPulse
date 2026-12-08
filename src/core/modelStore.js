// 模型档位存储：把可选模型从只读 config/models.yaml 迁到 data/model-profiles.json，
// 支持在「设置」里增删改写。key 不落在本文件，只存 apiKeyEnv 引用，
// 实际值写 .env（与连接器抽屉里的模型 key 输入共用同一份，避免两处不同步）。
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { mask } from "./envconfig.js";

const FILE = "model-profiles.json";

function filePath(root) {
  return path.join(root, "data", FILE);
}

function readStore(root) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(root), "utf8"));
    if (raw && Array.isArray(raw.profiles)) return raw;
  } catch {
    // 首次使用或文件损坏 → 从 YAML 迁移
  }
  return migrateFromYaml(root);
}

function migrateFromYaml(root) {
  let doc = {};
  try {
    doc = YAML.parse(fs.readFileSync(path.join(root, "config", "models.yaml"), "utf8")) || {};
  } catch (err) {
    console.error("[modelStore] 读取 models.yaml 失败:", err.message);
  }
  const profiles = Object.entries(doc.profiles || {}).map(([id, p]) => ({
    id,
    provider: p.provider || "openai-compatible",
    baseURL: p.baseURL || "",
    model: p.model || "",
    apiKeyEnv: p.apiKeyEnv || "",
    builtin: true
  }));
  const store = { defaultProfile: doc.defaultProfile || profiles[0]?.id || "", profiles };
  try {
    fs.writeFileSync(filePath(root), JSON.stringify(store, null, 2), "utf8");
  } catch (err) {
    console.error("[modelStore] 迁移持久化失败:", err.message);
  }
  return store;
}

function saveStore(root, store) {
  fs.writeFileSync(filePath(root), JSON.stringify(store, null, 2), "utf8");
}

function isValidId(id) {
  return /^[a-z0-9_-]{1,40}$/.test(String(id || ""));
}

// 界面视图：不返回 key 明文，只给状态与脱敏预览
export function listProfiles(root) {
  const store = readStore(root);
  return store.profiles.map((p) => {
    const keyEnv = p.apiKeyEnv || "";
    const needsKey = p.provider !== "ollama" && Boolean(keyEnv);
    const keyValue = needsKey ? process.env[keyEnv] || "" : "";
    return {
      id: p.id,
      provider: p.provider,
      baseURL: p.baseURL,
      model: p.model,
      apiKeyEnv: keyEnv,
      builtin: Boolean(p.builtin),
      default: store.defaultProfile === p.id,
      needsKey,
      keyConfigured: needsKey ? Boolean(keyValue) : true,
      // 兼容 /api/models 的旧字段（规则下拉与连接器面板仍在用）
      available: needsKey ? Boolean(keyValue) : true,
      keyMissing: needsKey && !keyValue ? keyEnv : null,
      keyPreview: keyValue ? mask(keyValue) : ""
    };
  });
}

// 内部运行时配置（给 organizer 用，含 key）
export function resolveProfile(root, id) {
  const p = readStore(root).profiles.find((x) => x.id === id);
  if (!p) return null;
  const keyEnv = p.apiKeyEnv || "";
  return {
    id: p.id,
    provider: p.provider,
    baseURL: p.baseURL,
    model: p.model,
    apiKey: keyEnv ? process.env[keyEnv] || "" : ""
  };
}

export function hasProfile(root, id) {
  return readStore(root).profiles.some((p) => p.id === id);
}

// 新增档位。keyEnv 由调用方分配并已写入 .env；这里只存引用。
export function createProfile(root, { id, provider, baseURL, model, apiKeyEnv }) {
  const cleanId = String(id || "").trim().toLowerCase();
  if (!isValidId(cleanId)) return { ok: false, error: "ID 只能用小写字母、数字、连字符、下划线（1-40 位）" };
  if (!provider || !model) return { ok: false, error: "供应商与模型名不能为空" };

  const store = readStore(root);
  if (store.profiles.some((p) => p.id === cleanId)) {
    return { ok: false, error: "已存在同名档位" };
  }
  const normalizedProvider = String(provider).trim();
  const normalizedURL = String(baseURL || "").trim();
  if (normalizedURL && !/^https?:\/\//.test(normalizedURL)) {
    return { ok: false, error: "接口地址需以 http(s):// 开头" };
  }

  store.profiles.push({
    id: cleanId,
    provider: normalizedProvider,
    baseURL: normalizedURL,
    model: String(model).trim().slice(0, 80),
    apiKeyEnv: String(apiKeyEnv || "").trim().slice(0, 60),
    builtin: false
  });
  if (!store.defaultProfile) store.defaultProfile = cleanId;
  saveStore(root, store);
  return { ok: true, profile: listProfiles(root).find((p) => p.id === cleanId) };
}

export function updateProfile(root, id, patch) {
  const store = readStore(root);
  const p = store.profiles.find((x) => x.id === id);
  if (!p) return { ok: false, error: "档位不存在" };
  if (patch.provider !== undefined) {
    if (!String(patch.provider).trim()) return { ok: false, error: "供应商不能为空" };
    p.provider = String(patch.provider).trim();
  }
  if (patch.baseURL !== undefined) {
    const url = String(patch.baseURL).trim();
    if (url && !/^https?:\/\//.test(url)) return { ok: false, error: "接口地址需以 http(s):// 开头" };
    p.baseURL = url;
  }
  if (patch.model !== undefined) {
    if (!String(patch.model).trim()) return { ok: false, error: "模型名不能为空" };
    p.model = String(patch.model).trim().slice(0, 80);
  }
  if (patch.apiKeyEnv !== undefined) p.apiKeyEnv = String(patch.apiKeyEnv).trim().slice(0, 60);
  saveStore(root, store);
  return { ok: true, profile: listProfiles(root).find((x) => x.id === id) };
}

export function removeProfile(root, id) {
  const store = readStore(root);
  const idx = store.profiles.findIndex((p) => p.id === id);
  if (idx === -1) return { ok: false, error: "档位不存在" };
  const [removed] = store.profiles.splice(idx, 1);
  if (store.defaultProfile === id) {
    store.defaultProfile = store.profiles[0]?.id || "";
  }
  saveStore(root, store);
  return { ok: true, removed: removed.id, newDefault: store.defaultProfile };
}

export function setDefaultProfile(root, id) {
  const store = readStore(root);
  if (!store.profiles.some((p) => p.id === id)) return { ok: false, error: "档位不存在" };
  store.defaultProfile = id;
  saveStore(root, store);
  return { ok: true, defaultProfile: id };
}

export function getDefaultProfile(root) {
  return readStore(root).defaultProfile || "";
}
