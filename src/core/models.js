// 模型档位：解析 config/models.yaml，供规则配置选择模型
// 只暴露档位 id/provider/model 名与可用性，绝不返回 key 本身。
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

export function listModelProfiles(root) {
  let doc = {};
  try {
    doc = YAML.parse(fs.readFileSync(path.join(root, "config", "models.yaml"), "utf8")) || {};
  } catch (err) {
    console.error("[models] 读取 models.yaml 失败:", err.message);
    doc = {};
  }

  const profiles = doc.profiles || {};
  return Object.entries(profiles).map(([id, p]) => {
    const keyEnv = p.apiKeyEnv || "";
    const needsKey = Boolean(keyEnv); // ollama 本地服务通常不需要 key
    const keyPresent = needsKey ? Boolean(process.env[keyEnv]) : true;
    return {
      id,
      provider: p.provider || "unknown",
      model: p.model || "",
      default: doc.defaultProfile === id,
      available: keyPresent,
      keyMissing: needsKey && !keyPresent ? keyEnv : null // 提示缺哪个环境变量
    };
  });
}

// 取一个档位的运行时配置（内部使用，含 baseURL/model/key），找不到返回 null
export function resolveModelProfile(root, profileId) {
  let doc = {};
  try {
    doc = YAML.parse(fs.readFileSync(path.join(root, "config", "models.yaml"), "utf8")) || {};
  } catch {
    return null;
  }
  const p = (doc.profiles || {})[profileId];
  if (!p) return null;
  const keyEnv = p.apiKeyEnv || "";
  return {
    id: profileId,
    provider: p.provider,
    baseURL: p.baseURL,
    model: p.model,
    apiKey: keyEnv ? process.env[keyEnv] || "" : ""
  };
}
