// 规则引擎：读取 config/rules.yaml，提供规则列表与运行时启停
// 启停状态单独持久化到 data/rule-state.json，避免改配置就得重写 YAML（也不污染开源配置）。
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

export function createRuleEngine(root) {
  const configPath = path.join(root, "config", "rules.yaml");
  const statePath = path.join(root, "data", "rule-state.json");

  let doc = { settings: {}, rules: [] };
  let state = {};

  function loadState() {
    try {
      state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    } catch {
      state = {};
    }
  }

  function persistState() {
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
    } catch (err) {
      console.error("[rules] 状态持久化失败:", err.message);
    }
  }

  function load() {
    loadState();
    try {
      const raw = fs.readFileSync(configPath, "utf8");
      doc = YAML.parse(raw) || {};
      if (!Array.isArray(doc.rules)) doc.rules = [];
    } catch (err) {
      console.error("[rules] 读取 rules.yaml 失败:", err.message);
      doc = { settings: {}, rules: [] };
    }
  }
  load();

  function isEnabled(rule) {
    // 运行时状态优先于 YAML 里声明的 enabled
    if (Object.prototype.hasOwnProperty.call(state, rule.id)) return Boolean(state[rule.id]);
    return rule.enabled !== false;
  }

  function list() {
    return doc.rules.map((rule) => ({
      id: rule.id,
      description: rule.description || "",
      kind: rule.kind || "event",
      priority: rule.priority ?? 0,
      enabled: isEnabled(rule),
      mutexKey: rule.mutexKey || null,
      trigger: rule.trigger || null,
      agent: rule.action?.agent || null
    }));
  }

  function toggle(id, enabled) {
    const rule = doc.rules.find((r) => r.id === id);
    if (!rule) return { ok: false, error: "规则不存在" };
    state[id] = Boolean(enabled);
    persistState();
    return { ok: true, id, enabled: Boolean(enabled) };
  }

  function settings() {
    return doc.settings || {};
  }

  return { list, toggle, settings, reload: load, configPath, statePath };
}
