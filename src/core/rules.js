// 规则引擎：内置规则来自 config/rules.yaml，用户自建规则存 data/custom-rules.json
// 启停状态持久化到 data/rule-state.json，三者互不污染。
// 执行器约定：fs 事件规则通过 match(exts/maxGarbledScore) 匹配事件，
// 动作 type=organize（整理为 md）或 notify（标记通知，邮件通道 Phase 3 接入）。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import YAML from "yaml";

export function createRuleEngine(root) {
  const configPath = path.join(root, "config", "rules.yaml");
  const statePath = path.join(root, "data", "rule-state.json");
  const customPath = path.join(root, "data", "custom-rules.json");
  // 规则级模型配置的覆盖层：内置规则来自只读 YAML，用户给每条规则选的模型存这里，
  // 既不改开源配置，又能在每条规则的界面里直接切换。
  const modelsPath = path.join(root, "data", "rule-models.json");

  let doc = { settings: {}, rules: [] };
  let state = {};
  let customRules = [];
  let ruleModels = {};

  function readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return fallback;
    }
  }

  function writeJsonSafe(file, data) {
    const text = JSON.stringify(data, null, 2);
    try {
      const tmp = file + ".tmp";
      fs.writeFileSync(tmp, text, "utf8");
      try {
        fs.renameSync(tmp, file);
      } catch {
        // rename 覆盖可能被系统拒绝（EPERM），回退直接覆盖
        fs.writeFileSync(file, text, "utf8");
        try {
          fs.unlinkSync(tmp);
        } catch {
          // 忽略
        }
      }
    } catch (err) {
      console.error("[rules] 持久化失败:", err.message);
      try {
        fs.writeFileSync(file, text, "utf8");
      } catch {
        // 最终兜底失败仅报错，不中断
      }
    }
  }

  function loadState() {
    state = readJson(statePath, {});
  }

  function loadCustom() {
    const raw = readJson(customPath, []);
    customRules = Array.isArray(raw) ? raw : [];
  }

  function loadModels() {
    const raw = readJson(modelsPath, {});
    ruleModels = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  }

  function load() {
    loadState();
    loadCustom();
    loadModels();
    try {
      const rawYaml = fs.readFileSync(configPath, "utf8");
      doc = YAML.parse(rawYaml) || {};
      if (!Array.isArray(doc.rules)) doc.rules = [];
    } catch (err) {
      console.error("[rules] 读取 rules.yaml 失败:", err.message);
      doc = { settings: {}, rules: [] };
    }
  }
  load();

  function isEnabled(rule) {
    if (Object.prototype.hasOwnProperty.call(state, rule.id)) return Boolean(state[rule.id]);
    return rule.enabled !== false;
  }

  // 把规则（内置或自定义）归一化成执行器可用的统一形状
  function normalize(rule, opts = {}) {
    const trigger = rule.trigger || null;
    // 内置 tidy-inbox 的条件写在 condition DSL 里，转换成 match
    let match = rule.match || null;
    if (!match && Array.isArray(rule.condition)) {
      const extCond = rule.condition.find((c) => c.field === "payload.ext" && c.op === "in");
      const garbledCond = rule.condition.find((c) => c.field === "payload.garbledScore" && ["lte", "lt"].includes(c.op));
      match = {
        exts: extCond?.value || null,
        maxGarbledScore: typeof garbledCond?.value === "number" ? garbledCond.value : null
      };
    }
    // 自定义规则的动作是 { type }，内置的是 { agent, ... }
    const actionType = rule.action?.type || (rule.action?.agent === "organizer" ? "organize" : null);
    return {
      id: rule.id,
      name: rule.name || rule.id,
      description: rule.description || "",
      kind: rule.kind || "event",
      priority: rule.priority ?? 0,
      enabled: isEnabled(rule),
      custom: Boolean(opts.custom),
      trigger,
      match,
      actionType,
      // 界面里为单条规则选的模型覆盖配置优先；空串表示用户显式选了「不用模型」
      modelProfile: Object.prototype.hasOwnProperty.call(ruleModels, rule.id)
        ? ruleModels[rule.id]
        : (rule.modelProfile || rule.action?.modelProfile || ""),
      agent: rule.action?.agent || null
    };
  }

  function list() {
    const builtin = doc.rules.map((r) => normalize(r));
    const custom = customRules.map((r) => normalize(r, { custom: true }));
    return [...builtin, ...custom];
  }

  function findRule(id) {
    const all = list();
    return all.find((r) => r.id === id) || null;
  }

  function toggle(id, enabled) {
    if (!findRule(id)) return { ok: false, error: "规则不存在" };
    state[id] = Boolean(enabled);
    writeJsonSafe(statePath, state);
    return { ok: true, id, enabled: Boolean(enabled) };
  }

  // ===== 自定义规则：创建 / 删除 =====
  const ALLOWED_EXTS = [".txt", ".md", ".log", ".csv", ".json"];
  const ALLOWED_ACTIONS = ["organize", "notify"];

  function slugId(name) {
    const base = String(name || "")
      .trim()
      .toLowerCase()
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
      .replace(/\s+/g, "-")
      .slice(0, 24);
    const suffix = crypto.randomBytes(3).toString("hex");
    return `user-${base || "rule"}-${suffix}`;
  }

  function addCustom({ name, description, exts, maxGarbledScore, action, modelProfile }) {
    const cleanName = String(name || "").trim();
    if (!cleanName) return { ok: false, error: "规则名称不能为空" };
    if (cleanName.length > 40) return { ok: false, error: "规则名称过长（最多 40 字）" };

    const cleanExts = Array.isArray(exts)
      ? exts.map((e) => String(e).toLowerCase().trim()).filter((e) => ALLOWED_EXTS.includes(e))
      : [];
    if (!cleanExts.length) return { ok: false, error: "至少选择一种文件类型" };
    if (!ALLOWED_ACTIONS.includes(action)) return { ok: false, error: "动作类型不支持" };

    const score = Number(maxGarbledScore);
    const cleanScore = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : 0.6;

    // 模型档位：空/未传 = 不用模型（纯确定性）；传了则存档位 id，执行时再校验
    const model = modelProfile ? String(modelProfile).trim().slice(0, 40) : "";

    // 重名提示（允许，但给出提示性错误避免混淆）
    if (customRules.some((r) => r.name === cleanName)) {
      return { ok: false, error: "已存在同名规则，换个名字吧" };
    }

    const rule = {
      id: slugId(cleanName),
      name: cleanName,
      description: String(description || "").trim().slice(0, 120),
      createdAt: new Date().toISOString(),
      trigger: { source: "fs", type: "file.created", pathGlob: "inbox/**/*" },
      match: { exts: cleanExts, maxGarbledScore: cleanScore },
      action: { type: action },
      modelProfile: model
    };
    customRules.push(rule);
    writeJsonSafe(customPath, customRules);
    return { ok: true, rule: normalize(rule, { custom: true }) };
  }

  function removeCustom(id) {
    const idx = customRules.findIndex((r) => r.id === id);
    if (idx === -1) return { ok: false, error: "自定义规则不存在（内置规则不可删除，只能停用）" };
    const removed = customRules.splice(idx, 1)[0];
    writeJsonSafe(customPath, customRules);
    delete state[id];
    writeJsonSafe(statePath, state);
    if (Object.prototype.hasOwnProperty.call(ruleModels, id)) {
      delete ruleModels[id];
      writeJsonSafe(modelsPath, ruleModels);
    }
    return { ok: true, removed: removed.id };
  }

  // 给单条规则设置/清除模型档位（内置与自定义规则都支持，只写覆盖层）
  function setModelProfile(id, profileId) {
    if (!findRule(id)) return { ok: false, error: "规则不存在" };
    const profile = String(profileId || "").trim().slice(0, 40);
    if (profile) ruleModels[id] = profile;
    else delete ruleModels[id]; // 空串=恢复默认（内置规则即不用模型）
    writeJsonSafe(modelsPath, ruleModels);
    return { ok: true, id, modelProfile: profile };
  }

  function settings() {
    return doc.settings || {};
  }

  return {
    list, toggle, settings, reload: load,
    addCustom, removeCustom, findRule, setModelProfile,
    configPath, statePath, customPath, modelsPath
  };
}
