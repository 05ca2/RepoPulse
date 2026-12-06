// 连接器管理器：统一加载配置、检测各连接器状态，供 API 与面板调用
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import YAML from "yaml";
import * as obsidian from "./obsidian.js";
import { readConnectorState } from "../core/envconfig.js";

const CONNECTOR_DEFS = [
  {
    id: "github",
    name: "GitHub",
    description: "Webhook 监听 push / PR / issues，CLI 直连仓库",
    icon: "M12 2C6.48 2 2 6.58 2 12.26c0 4.55 2.87 8.4 6.84 9.77.5.1.68-.22.68-.49 0-.24-.01-1.05-.01-1.9-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.35 1.12 2.92.86.09-.66.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.3 9.3 0 0 1 12 6.96c.85 0 1.7.12 2.5.34 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.47-.01 2.81 0 .27.18.6.69.49A10.26 10.26 0 0 0 22 12.26C22 6.58 17.52 2 12 2z",
    color: "#181717"
  },
  {
    id: "notion",
    name: "Notion",
    description: "Integration Webhook 监听页面更新，需公网 HTTPS 回调",
    icon: "M4 4h16v16H4V4zm3 3v10h2v-4l3 4h2l-3-4 3-4h-2l-3 4V7H7z",
    color: "#000000"
  },
  {
    id: "obsidian",
    name: "Obsidian",
    description: "监听 vault 目录，写回限定白名单目录",
    icon: "M12 2 2 7l10 5 10-5-10-5zm0 7L4.5 5.5 12 2l7.5 3.5L12 9zM4 9v8l8 4 8-4V9l-8 4-8-4z",
    color: "#7c3aed"
  },
  {
    id: "mail",
    name: "邮件",
    description: "SMTP 通知通道，支持主通道 + 备用兜底",
    icon: "M2 4h20v16H2V4zm2 3v10h16V7l-8 5-8-5zm0-1 8 5 8-5H4z",
    color: "#ea4335"
  },
  {
    id: "ima",
    name: "ima",
    description: "知识库保存与检索，定时或手动触发",
    icon: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 3v14M5 12h14",
    color: "#2563eb"
  }
];

export function loadConfig(ROOT) {
  const cfgPath = path.join(ROOT, "config/connectors.yaml");
  try {
    return YAML.parse(fs.readFileSync(cfgPath, "utf8")) || {};
  } catch {
    return {};
  }
}

// GitHub：优先用 gh CLI 检测真实登录态与仓库
function probeGithub(cfg, env) {
  const enabled = Boolean(cfg?.github?.enabled);
  let account = null;
  let ghAvailable = false;
  try {
    const out = execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", timeout: 8000, env });
    account = out.trim();
    ghAvailable = true;
  } catch {
    ghAvailable = false;
  }
  let repo = null;
  if (ghAvailable) {
    try {
      repo = execFileSync("gh", ["repo", "view", "--json", "nameWithOwner,url", "-q", ".nameWithOwner"], {
        encoding: "utf8", timeout: 8000, cwd: process.cwd(), env
      }).trim();
    } catch {
      repo = null;
    }
  }
  return {
    ok: ghAvailable,
    enabled,
    account,
    repo,
    detail: ghAvailable
      ? (repo ? "GitHub 已连接 · " + account + " · 仓库 " + repo : "GitHub 已登录 · " + account + " · 当前目录无仓库")
      : "gh CLI 未登录（运行 gh auth login）",
    webhookConfigured: Boolean(env.GITHUB_WEBHOOK_SECRET)
  };
}

function probeNotion(cfg, env) {
  const token = Boolean(env.NOTION_TOKEN);
  return {
    ok: token,
    enabled: Boolean(cfg?.notion?.enabled),
    detail: token ? "Notion Token 已配置" : "未配置 NOTION_TOKEN",
    webhookConfigured: Boolean(env.NOTION_WEBHOOK_SECRET)
  };
}

function probeMail(cfg, env) {
  const smtp = Boolean(env.SMTP_URL);
  return {
    ok: smtp,
    enabled: cfg?.mail?.enabled !== false,
    detail: smtp ? "SMTP 已配置 · " + (env.MAIL_TO || "未设置收件人") : "未配置 SMTP_URL",
    backup: Boolean(env.SMTP_URL_BACKUP)
  };
}

function probeIma(cfg) {
  return {
    ok: false,
    enabled: Boolean(cfg?.ima?.enabled),
    detail: "ima 为手动/定时模式，暂无实时 Webhook"
  };
}

// 汇总所有连接器状态（不返回任何密钥值）
export function listConnectors(ROOT, env = process.env) {
  const cfg = loadConfig(ROOT);
  const state = readConnectorState(ROOT); // 应用内「连接配置」的启用开关，优先于 YAML
  const obsCfg = obsidian.readConfig(cfg.obsidian, env);
  // Obsidian 的 detail 文案含启用状态，需要把覆盖后的 enabled 传进探测
  if (Object.prototype.hasOwnProperty.call(state, "obsidian")) {
    obsCfg.enabled = Boolean(state.obsidian);
  }
  const probes = {
    github: () => probeGithub(cfg, env),
    notion: () => probeNotion(cfg, env),
    obsidian: () => {
      const ping = obsidian.ping(obsCfg);
      return {
        ...obsidian.meta,
        ...ping,
        detail: ping.reason,
        enabled: obsCfg.enabled,
        whitelist: obsCfg.writeWhitelist,
        vaultPath: ping.vaultPath || ""
      };
    },
    mail: () => ({ ...probeMail(cfg, env), name: "邮件" }),
    ima: () => probeIma(cfg)
  };

  return CONNECTOR_DEFS.map((def) => {
    const probe = probes[def.id] ? probes[def.id]() : {};
    // 应用内「连接配置」的启用开关（data/connector-state.json）优先于 YAML
    const state = readConnectorState(ROOT);
    const enabledOverride = Object.prototype.hasOwnProperty.call(state, def.id)
      ? Boolean(state[def.id])
      : undefined;
    return {
      id: def.id,
      name: def.name,
      description: def.description,
      icon: def.icon,
      color: def.color,
      ...probe,
      enabled: enabledOverride !== undefined ? enabledOverride : probe.enabled
    };
  });
}

// 带 TTL 的缓存：gh CLI 冷启动 + 网络往返约需 1~4 秒，
// 健康检测与面板刷新不能每次都等，缓存 30 秒可接受（连接器状态不是强实时）。
const CONNECTOR_TTL_MS = 30000;
let connectorCache = { at: 0, value: null };

export function listConnectorsCached(ROOT, env = process.env, ttlMs = CONNECTOR_TTL_MS) {
  const now = Date.now();
  if (connectorCache.value && now - connectorCache.at < ttlMs) return connectorCache.value;
  const fresh = listConnectors(ROOT, env);
  connectorCache = { at: now, value: fresh };
  return fresh;
}

// 连接/断开等状态变更后主动失效缓存
export function invalidateConnectorCache() {
  connectorCache = { at: 0, value: null };
}
