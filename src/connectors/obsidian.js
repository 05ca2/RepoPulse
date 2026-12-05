// Obsidian 连接器：检测 vault 目录、监听笔记变化、通过 Local REST API 写回白名单目录
import fs from "node:fs";
import path from "node:path";

export const meta = {
  id: "obsidian",
  name: "Obsidian",
  description: "监听 vault 目录变化，写回限定在白名单目录（Inbox/、Research/）",
  capabilities: ["vault-watch", "rest-writeback"]
};

// 读取 Obsidian 配置（凭证只从环境变量读，不进日志）
export function readConfig(config, env = process.env) {
  const vaultPath = env.OBSIDIAN_VAULT_PATH || "";
  const apiKey = env.OBSIDIAN_API_KEY || "";
  const writeWhitelist = config?.writeWhitelist || ["Inbox/", "Research/"];
  const forbiddenPaths = config?.forbiddenPaths || [".obsidian/"];
  return {
    vaultPath,
    apiKey,
    apiBase: config?.apiBase || "https://127.0.0.1:27124",
    writeWhitelist,
    forbiddenPaths,
    enabled: Boolean(config?.enabled)
  };
}

// 检测 vault 是否真实可用：路径存在且含 .obsidian 目录
export function ping(cfg) {
  if (!cfg.enabled) return { ok: false, reason: "连接器未启用（config/connectors.yaml: obsidian.enabled）" };
  if (!cfg.vaultPath) return { ok: false, reason: "未配置 OBSIDIAN_VAULT_PATH（见 .env.example）" };
  if (!fs.existsSync(cfg.vaultPath)) return { ok: false, reason: "vault 路径不存在：" + cfg.vaultPath };
  if (!fs.statSync(cfg.vaultPath).isDirectory()) return { ok: false, reason: "vault 路径不是目录" };
  const hasObsidianDir = fs.existsSync(path.join(cfg.vaultPath, ".obsidian"));
  return {
    ok: true,
    vaultPath: cfg.vaultPath,
    isVault: hasObsidianDir,
    noteCount: countMarkdown(cfg.vaultPath),
    writeBackAvailable: Boolean(cfg.apiKey),
    reason: hasObsidianDir ? "vault 已就绪" : "目录存在但未发现 .obsidian/（可能是普通文件夹）"
  };
}

// 统计 vault 内 Markdown 笔记数（跳过 .obsidian 配置目录）
function countMarkdown(dir) {
  let count = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".obsidian" || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) count += countMarkdown(full);
      else if (entry.name.endsWith(".md")) count++;
    }
  } catch {
    // 目录不可读时返回已统计数量
  }
  return count;
}

// 校验写回路径是否在白名单内且不在禁止目录
export function isWriteAllowed(relPath, cfg) {
  const normalized = relPath.replace(/\\/g, "/");
  for (const forbidden of cfg.forbiddenPaths) {
    if (normalized.startsWith(forbidden.replace(/\/$/, ""))) return false;
  }
  return cfg.writeWhitelist.some((dir) => normalized.startsWith(dir.replace(/\/$/, "") + "/"));
}

// 通过 Local REST API 写回（Phase 3 接入事件流时启用）
export async function writeBack(cfg, relPath, content) {
  if (!isWriteAllowed(relPath, cfg)) {
    throw new Error("写回路径不在白名单内：" + relPath);
  }
  if (!cfg.apiKey) throw new Error("未配置 OBSIDIAN_API_KEY");
  const url = cfg.apiBase.replace(/\/$/, "") + "/vault/" + encodeURIComponent(relPath);
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: "Bearer " + cfg.apiKey,
      "Content-Type": "text/markdown"
    },
    body: content
  });
  if (!res.ok) throw new Error("Obsidian 写回失败：HTTP " + res.status);
  return { ok: true, path: relPath };
}
