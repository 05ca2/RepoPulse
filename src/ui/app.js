// 面板前端入口：登录态校验、主题设置、连接器、反馈、WebSocket 与实时事件流
// 未登录直接跳转登录页（顶层 await，ES Module 支持）
const authResult = await fetch("/api/auth/me").then((r) => r.json()).catch(() => ({ ok: false }));
if (!authResult.ok) {
  location.href = "/login.html";
  throw new Error("redirecting to login");
}
const currentUser = authResult.user;
const isFrozen = Boolean(authResult.frozen);

const statusEl = document.getElementById("ws-status");
const listEl = document.getElementById("event-list");
const searchEl = document.getElementById("event-search");

// ===== 主题设置：浅色 / 深色 / 跟随系统 =====
const THEME_KEY = "repopulse.theme";
const themeOptions = document.getElementById("theme-options");
const settingsOverlay = document.getElementById("settings-overlay");
const settingsBtn = document.getElementById("settings-btn");
const settingsClose = document.getElementById("settings-close");
const media = window.matchMedia("(prefers-color-scheme: dark)");

function getStoredTheme() {
  // URL 参数 ?theme=light|dark|system 可临时覆盖，便于预览与调试
  const override = new URLSearchParams(location.search).get("theme");
  if (override === "light" || override === "dark" || override === "system") return override;
  try {
    return localStorage.getItem(THEME_KEY) || "system";
  } catch {
    return "system";
  }
}

function resolveTheme(mode) {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  return media.matches ? "dark" : "light";
}

function applyTheme(mode) {
  const resolved = resolveTheme(mode);
  document.documentElement.setAttribute("data-theme", resolved);
  for (const btn of themeOptions.querySelectorAll(".theme-option")) {
    btn.classList.toggle("active", btn.dataset.themeValue === mode);
  }
}

function setTheme(mode) {
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    // 隐私模式下 localStorage 可能不可用，仍在当前会话生效
  }
  applyTheme(mode);
}

themeOptions.addEventListener("click", (event) => {
  const btn = event.target.closest(".theme-option");
  if (btn) setTheme(btn.dataset.themeValue);
});

// 跟随系统：系统主题变化时实时响应
media.addEventListener("change", () => {
  if (getStoredTheme() === "system") applyTheme("system");
});

settingsBtn.addEventListener("click", () => {
  settingsOverlay.hidden = false;
});
settingsClose.addEventListener("click", () => {
  settingsOverlay.hidden = true;
});
settingsOverlay.addEventListener("click", (event) => {
  if (event.target === settingsOverlay) settingsOverlay.hidden = true;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    settingsOverlay.hidden = true;
    document.getElementById("connectors-overlay").hidden = true;
    document.getElementById("rule-form-overlay").hidden = true;
  }
});

applyTheme(getStoredTheme());

// ===== 连接器面板 =====
const connectorsBtn = document.getElementById("connectors-btn");
const connectorsOverlay = document.getElementById("connectors-overlay");
const connectorsClose = document.getElementById("connectors-close");
const connectorsList = document.getElementById("connectors-list");

connectorsBtn.addEventListener("click", () => {
  connectorsOverlay.hidden = false;
  loadConnectors();
});

// URL 参数 ?panel=connectors 可默认打开连接器面板，便于预览与调试
const openConnectorsByUrl = new URLSearchParams(location.search).get("panel") === "connectors";
if (openConnectorsByUrl) connectorsOverlay.hidden = false;
connectorsClose.addEventListener("click", () => {
  connectorsOverlay.hidden = true;
});
connectorsOverlay.addEventListener("click", (event) => {
  if (event.target === connectorsOverlay) connectorsOverlay.hidden = true;
});

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = String(text ?? "");
  return div.innerHTML;
}

async function loadConnectors() {
  connectorsList.innerHTML = "<p class='muted'>加载中...</p>";
  try {
    const [res, cfgRes] = await Promise.all([
      fetch("/api/connectors"),
      fetch("/api/connector-config")
    ]);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const cfg = cfgRes.ok ? await cfgRes.json() : { fields: [] };
    renderConnectors(data.connectors || [], cfg.fields || []);
  } catch (err) {
    connectorsList.innerHTML = "<p class='muted'>加载失败：" + escapeHtml(err.message) + "</p>";
  }
}

// 每个连接器卡片内嵌配置表单：直接在应用里填 .env 凭证 + 启用开关
const CONNECTOR_GROUPS = {
  obsidian: ["OBSIDIAN_VAULT_PATH", "OBSIDIAN_API_KEY"],
  mail: ["SMTP_URL", "MAIL_FROM", "MAIL_TO"],
  notion: ["NOTION_TOKEN", "NOTION_WEBHOOK_SECRET"],
  github: ["GITHUB_TOKEN"],
  ima: []
};

function renderConnectors(list, envFields) {
  connectorsList.innerHTML = "";
  const fieldByKey = {};
  for (const f of envFields) fieldByKey[f.key] = f;

  for (const c of list) {
    const card = document.createElement("div");
    card.className = "connector-card";
    const online = Boolean(c.ok);
    const dotClass = online ? "on" : "off";
    const statusText = online ? "已连接" : "未连接";

    let meta = "";
    if (c.account) meta += "账号：" + escapeHtml(c.account) + "<br>";
    if (c.repo) meta += "仓库：" + escapeHtml(c.repo) + "<br>";
    if (c.vaultPath) meta += "Vault：" + escapeHtml(c.vaultPath) + "<br>";
    if (c.noteCount !== undefined) meta += "笔记数：" + c.noteCount + "<br>";
    if (c.whitelist) meta += "写入白名单：" + c.whitelist.map(escapeHtml).join(", ") + "<br>";
    if (c.webhookConfigured) meta += "Webhook 密钥已配置<br>";
    if (c.backup) meta += "备用邮件通道已配置<br>";

    // 内嵌配置表单（该连接器对应的 env 字段）
    const keys = CONNECTOR_GROUPS[c.id] || [];
    let formHtml = "";
    if (keys.length) {
      formHtml = "<div class='cfg-form'>";
      for (const key of keys) {
        const f = fieldByKey[key];
        if (!f) continue;
        const valueAttr = f.configured && !f.secret ? " value='" + escapeHtml(f.preview) + "'" : "";
        const hint = f.configured
          ? (f.secret ? "已配置（" + escapeHtml(f.preview) + "）" : "已配置")
          : "未配置";
        formHtml +=
          "<label class='cfg-row'>" +
          "<span class='cfg-label'>" + escapeHtml(f.label) +
          " <em class='" + (f.configured ? "cfg-ok" : "cfg-warn") + "'>" + hint + "</em></span>" +
          "<input type='text' class='cfg-input' data-env-key='" + escapeHtml(f.key) + "'" +
          " placeholder='" + escapeHtml(f.placeholder) + "'" + valueAttr + ">" +
          "</label>";
      }
      formHtml +=
        "<div class='cfg-actions'>" +
        "<label class='cfg-toggle'><input type='checkbox' class='cfg-enabled' " + (c.enabled ? "checked" : "") + "> 启用此连接器</label>" +
        "<button class='btn-sm primary' data-action='save-cfg' data-connector='" + escapeHtml(c.id) + "'>保存配置</button>" +
        "</div>" +
        "<div class='message cfg-message'></div>" +
        "</div>";
    }

    card.innerHTML =
      "<svg class='connector-icon' viewBox='0 0 24 24' fill='" + escapeHtml(c.color) + "'><path d='" + escapeHtml(c.icon) + "'/></svg>" +
      "<div class='connector-main'>" +
        "<div class='connector-title'><span class='connector-dot " + dotClass + "'></span>" +
          escapeHtml(c.name) + " <span class='connector-status'>" + statusText + "</span></div>" +
        "<p class='connector-desc'>" + escapeHtml(c.description) + "</p>" +
        "<p class='connector-desc'>" + escapeHtml(c.detail || "") + "</p>" +
        (meta ? "<p class='connector-meta'>" + meta + "</p>" : "") +
        formHtml +
      "</div>";

    card.addEventListener("click", async (event) => {
      const btn = event.target.closest("button[data-action]");
      if (!btn) return;
      const act = btn.dataset.action;
      if (act === "refresh") {
        loadConnectors();
      } else if (act === "save-cfg") {
        const form = btn.closest(".cfg-form");
        const msg = form.querySelector(".cfg-message");
        msg.className = "message cfg-message";
        msg.textContent = "保存中...";
        btn.disabled = true;
        const fields = {};
        for (const input of form.querySelectorAll(".cfg-input")) {
          if (input.value.trim()) fields[input.dataset.envKey] = input.value.trim();
        }
        const enabled = {};
        enabled[btn.dataset.connector] = form.querySelector(".cfg-enabled").checked;
        try {
          const res = await fetch("/api/connector-config", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fields, enabled })
          });
          const data = await res.json();
          if (data.ok) {
            msg.className = "message ok cfg-message";
            msg.textContent = "已保存，连接器状态已刷新";
            setTimeout(() => loadConnectors(), 900);
          } else {
            msg.className = "message err cfg-message";
            msg.textContent = data.error || "保存失败";
          }
        } catch (err) {
          msg.className = "message err cfg-message";
          msg.textContent = "网络异常：" + err.message;
        } finally {
          btn.disabled = false;
        }
      }
    });

    connectorsList.appendChild(card);
  }
}

// ===== 事件流渲染：同一 id 更新状态而非新增行 =====
const STATUS_TEXT = { pending: "待处理", done: "已整理", failed: "失败", running: "进行中" };

function statusClass(status) {
  return "status s-" + (status || "pending");
}

function renderEvent(evt) {
  if (!evt || !evt.id) return;
  const empty = listEl.querySelector(".muted");
  if (empty) empty.remove();

  let row = listEl.querySelector(`.event-row[data-id="${evt.id}"]`);
  const isNew = !row;

  // 「规则就绪」事件：渲染成醒目的就绪卡片，明确告诉用户这条规则已开始工作
  if (evt.type === "rule.ready" || evt.payload?.ready === true) {
    const p = evt.payload || {};
    const caps = Array.isArray(p.capabilities) ? p.capabilities : [];
    const reasonText = p.reason === "created" ? "创建时就绪" : p.reason === "enabled" ? "重新启用" : "模型已切换";
    const timeText = new Date(evt.ts || Date.now()).toLocaleTimeString("zh-CN", { hour12: false });
    const html =
      "<div class='ready-head'>" +
        "<span class='ready-dot'></span>" +
        "<strong>已就绪 · " + escapeHtml(p.ruleName || evt.path || "自动化") + "</strong>" +
        "<span class='ready-badge'>" + (p.analyzing ? "模型分析中" : p.enhanced ? "模型已分析" : "本地分析") + "</span>" +
      "</div>" +
      "<div class='ready-body'>" + escapeHtml(p.summary || "规则已就绪，开始工作。") + "</div>" +
      (caps.length ? "<div class='ready-caps'>" + caps.map((c) => "<span>" + escapeHtml(c) + "</span>").join("") + "</div>" : "") +
      "<div class='ready-foot'>使用模型：" + escapeHtml(p.model || "本地分析") +
        " · " + reasonText + " · " + timeText + "</div>";
    if (isNew) {
      row = document.createElement("div");
      row.className = "event-row event-ready";
      row.dataset.id = evt.id;
      row.dataset.source = evt.source || "system";
      row.innerHTML = html;
      listEl.prepend(row);
      if (typeof applySourceFilter === "function") applySourceFilter();
    } else {
      // 模型分析完成后同一条事件会带新 payload 过来——原地刷新
      row.innerHTML = html;
    }
    return;
  }

  if (isNew) {
    row = document.createElement("div");
    row.className = "event-row";
    row.dataset.id = evt.id;
    row.dataset.source = evt.source || "";
    row.innerHTML =
      "<span class='ts'></span><span class='type'></span><span class='path'></span>" +
      "<span class='actions'><span class='status'></span><button class='btn-mini' data-organize hidden>整理</button></span>";
    row.querySelector(".ts").textContent = new Date(evt.ts || Date.now()).toLocaleTimeString("zh-CN", { hour12: false });
    row.querySelector(".type").textContent = evt.type || "unknown";
    const pathEl = row.querySelector(".path");
    pathEl.textContent = evt.path || "-";
    pathEl.title = evt.payload?.output ? `产出：${evt.payload.output}` : evt.path || "";
  }

  const status = evt.status || "pending";
  const statusElInRow = row.querySelector(".status");
  statusElInRow.textContent = STATUS_TEXT[status] || status;
  statusElInRow.className = statusClass(status);

  // 待处理事件给一个「整理」按钮（自动规则未命中时的人工兜底）
  const btn = row.querySelector("[data-organize]");
  if (btn) {
    btn.hidden = status !== "pending" && status !== "failed";
    btn.dataset.id = evt.id;
  }

  if (isNew) {
    listEl.prepend(row);
    // 新事件到来自动套用当前筛选条件
    if (typeof applySourceFilter === "function") applySourceFilter();
  }
}

// 事件行内「整理」按钮：事件委托，避免每行单独绑定
listEl.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-organize]");
  if (!btn) return;
  const id = btn.dataset.id;
  btn.disabled = true;
  btn.textContent = "整理中";
  try {
    const res = await fetch(`/api/events/${encodeURIComponent(id)}/organize`, { method: "POST" });
    const data = await res.json();
    if (!data.ok) {
      btn.textContent = "失败";
      btn.title = data.reason || data.error || "整理失败";
    }
  } catch {
    btn.textContent = "失败";
  } finally {
    btn.disabled = false;
    refreshStats();
    refreshQueue();
  }
});

// ===== 顶部统计 =====
const statEls = {
  events: document.getElementById("stat-events"),
  organized: document.getElementById("stat-organized"),
  notifyOk: document.getElementById("stat-notify-ok"),
  failed: document.getElementById("stat-failed")
};

function applyStats(stats) {
  if (!stats) return;
  statEls.events.textContent = String(stats.total ?? 0);
  statEls.organized.textContent = String(stats.organized ?? 0);
  statEls.notifyOk.textContent = String(stats.notifySuccess ?? 0);
  statEls.failed.textContent = String((stats.failed ?? 0) + (stats.notifyFailed ?? 0));
}

async function refreshStats() {
  try {
    const res = await fetch("/api/stats");
    if (!res.ok) return;
    const data = await res.json();
    if (data.ok) applyStats(data.stats);
  } catch {
    // 网络抖动时保留上次数值
  }
}

// ===== 规则开关 =====
const ruleToggles = document.getElementById("rule-toggles");

async function loadRules() {
  try {
    const res = await fetch("/api/rules");
    if (!res.ok) {
      ruleToggles.innerHTML = "<p class='muted'>规则读取失败（需登录）</p>";
      return;
    }
    const data = await res.json();
    if (!data.ok || !data.rules?.length) {
      ruleToggles.innerHTML = "<p class='muted'>未配置规则</p>";
      return;
    }

    ruleToggles.innerHTML = "";
    // 规则、模型档位、今日执行情况一起取
    let profiles = [];
    let activity = {};
    try {
      const [mRes, aRes] = await Promise.all([fetch("/api/models"), fetch("/api/rules/activity")]);
      if (mRes.ok) {
        const mData = await mRes.json();
        if (mData.ok) profiles = mData.profiles || [];
      }
      if (aRes.ok) {
        const aData = await aRes.json();
        if (aData.ok) activity = aData.activity || {};
      }
    } catch {
      // 拉取失败时降级显示
    }

    for (const rule of data.rules) {
      const act = activity[rule.id] || { count: 0, done: 0, failed: 0, last: null };
      const lastText = act.last
        ? new Date(act.last).toLocaleTimeString("zh-CN", { hour12: false })
        : "尚未执行";
      const actText = act.count
        ? `今日 ${act.count} 次 · 成功 ${act.done} 失败 ${act.failed} · 最后 ${lastText}`
        : "今日未执行";
      const actClass = act.failed > 0 ? "rule-activity warn" : act.count > 0 ? "rule-activity ok" : "rule-activity idle";
      const item = document.createElement("div");
      item.className = "rule-item rule-item-stacked";
      item.title = rule.description || rule.id;
      const badge = rule.custom ? "<span class='rule-badge'>自定义</span>" : "";
      const del = rule.custom
        ? "<button class='rule-del' data-rule-del='" + escapeHtml(rule.id) + "' title='删除规则'>×</button>"
        : "";

      let modelOpts = "<option value=''>不用模型（本地整理）</option>";
      for (const p of profiles) {
        const selected = rule.modelProfile === p.id ? " selected" : "";
        const missing = p.available ? "" : "（key 未配）";
        modelOpts +=
          "<option value='" + escapeHtml(p.id) + "'" + selected + ">" +
          escapeHtml(p.id) + " · " + escapeHtml(p.model) + missing +
          "</option>";
      }

      item.innerHTML =
        "<div class='rule-main-row'>" +
          "<span class='rule-name'>" + escapeHtml(rule.name || rule.id) + badge + "</span>" +
          "<span class='rule-ctrls'>" + del +
          "<input type='checkbox' class='rule-check' " + (rule.enabled ? "checked" : "") + "></span>" +
        "</div>" +
        "<div class='rule-model-row'>" +
          "<span class='rule-model-label'>模型</span>" +
          "<select class='rule-model-select' data-rule-model='" + escapeHtml(rule.id) +
          "' data-previous='" + escapeHtml(rule.modelProfile || "") + "' title='为这条规则单独配置模型'>" +
          modelOpts + "</select>" +
        "</div>" +
        "<div class='rule-foot-row'>" +
          "<span class='" + actClass + "' title='今日执行情况'>" + escapeHtml(actText) + "</span>" +
          "<button class='btn-mini rule-run' data-rule-run='" + escapeHtml(rule.id) + "' " + (rule.enabled ? "" : "disabled title='先启用规则'") + ">▶ 运行</button>" +
        "</div>";
      item.querySelector(".rule-check").dataset.ruleId = rule.id;
      ruleToggles.appendChild(item);
    }
  } catch (err) {
    ruleToggles.innerHTML = "<p class='muted'>规则加载异常：" + escapeHtml(err.message) + "</p>";
  }
}

// 「▶ 运行」：往 inbox 写一份测试文件，走完整链路，当场验证规则是否真在执行
ruleToggles.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-rule-run]");
  if (!btn) return;
  const id = btn.dataset.ruleRun;
  btn.disabled = true;
  const oldText = btn.textContent;
  btn.textContent = "运行中";
  try {
    const res = await fetch(`/api/rules/${encodeURIComponent(id)}/run`, { method: "POST" });
    const data = await res.json();
    if (data.ok) {
      btn.textContent = "已触发";
      setTimeout(() => { loadRules(); refreshStats(); }, 1500);
    } else {
      btn.textContent = "失败";
      alert("立即运行失败：" + (data.error || "未知错误"));
    }
  } catch (err) {
    btn.textContent = "失败";
    alert("网络异常：" + err.message);
  } finally {
    setTimeout(() => { btn.disabled = false; btn.textContent = oldText; }, 2500);
  }
});

// 单条规则切换模型：即时保存到服务端覆盖层，失败回滚
ruleToggles.addEventListener("change", async (event) => {
  const sel = event.target.closest(".rule-model-select");
  if (!sel) return;
  const id = sel.dataset.ruleModel;
  const profile = sel.value;
  const previous = sel.dataset.previous ?? "";
  sel.disabled = true;
  try {
    const res = await fetch(`/api/rules/${encodeURIComponent(id)}/model`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelProfile: profile })
    });
    const data = await res.json();
    if (!data.ok) {
      sel.value = previous; // 失败回滚
      alert("模型设置失败：" + (data.error || "未知错误"));
    } else {
      sel.dataset.previous = profile;
    }
  } catch (err) {
    sel.value = previous;
    alert("网络异常：" + err.message);
  } finally {
    sel.disabled = false;
  }
});

// 删除自定义规则（事件委托，避免每条规则单独绑定）
ruleToggles.addEventListener("click", async (event) => {
  const delBtn = event.target.closest("[data-rule-del]");
  if (!delBtn) return;
  const id = delBtn.dataset.ruleDel;
  if (!confirm("确定删除这条自定义规则吗？（只是想停用的话请用开关，不用删除）")) return;
  delBtn.disabled = true;
  try {
    const res = await fetch(`/api/rules/${encodeURIComponent(id)}`, { method: "DELETE" });
    const data = await res.json();
    if (!data.ok) alert("删除失败：" + (data.error || "未知错误"));
    loadRules();
  } catch (err) {
    alert("删除异常：" + err.message);
  }
});

// ===== 新建自动化规则 =====
const ruleFormOverlay = document.getElementById("rule-form-overlay");
const ruleAddBtn = document.getElementById("rule-add-btn");
const ruleFormClose = document.getElementById("rule-form-close");
const ruleFormSubmit = document.getElementById("rule-form-submit");
const ruleFormMessage = document.getElementById("rule-form-message");
const ruleNameInput = document.getElementById("rule-name");
const ruleDescInput = document.getElementById("rule-desc");
const ruleScoreInput = document.getElementById("rule-score");
const ruleScoreValue = document.getElementById("rule-score-value");
const ruleActionSelect = document.getElementById("rule-action");

ruleAddBtn.addEventListener("click", () => {
  ruleFormMessage.className = "message";
  ruleFormMessage.textContent = "";
  ruleFormOverlay.hidden = false;
});
ruleFormClose.addEventListener("click", () => {
  ruleFormOverlay.hidden = true;
});
ruleFormOverlay.addEventListener("click", (event) => {
  if (event.target === ruleFormOverlay) ruleFormOverlay.hidden = true;
});

ruleScoreInput.addEventListener("input", () => {
  ruleScoreValue.textContent = ruleScoreInput.value;
});

ruleFormSubmit.addEventListener("click", async () => {
  const name = ruleNameInput.value.trim();
  const exts = [];
  for (const cb of document.querySelectorAll("#rule-exts input:checked")) {
    exts.push(cb.value);
  }
  ruleFormSubmit.disabled = true;
  try {
    const res = await fetch("/api/rules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        description: ruleDescInput.value.trim(),
        exts,
        maxGarbledScore: Number(ruleScoreInput.value),
        action: ruleActionSelect.value,
        modelProfile: ruleModelSelect.value
      })
    });
    const data = await res.json();
    if (data.ok) {
      ruleFormMessage.className = "message ok";
      ruleFormMessage.textContent = "已创建：" + data.rule.name;
      ruleNameInput.value = "";
      ruleDescInput.value = "";
      setTimeout(() => {
        ruleFormOverlay.hidden = true;
        loadRules();
      }, 800);
    } else {
      ruleFormMessage.className = "message err";
      ruleFormMessage.textContent = data.error || "创建失败";
    }
  } catch (err) {
    ruleFormMessage.className = "message err";
    ruleFormMessage.textContent = "网络异常：" + err.message;
  } finally {
    ruleFormSubmit.disabled = false;
  }
});

ruleToggles.addEventListener("change", async (event) => {
  const cb = event.target.closest(".rule-check");
  if (!cb) return;
  const id = cb.dataset.ruleId;
  const enabled = cb.checked;
  cb.disabled = true;
  try {
    const res = await fetch(`/api/rules/${encodeURIComponent(id)}/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled })
    });
    const data = await res.json();
    if (!data.ok) cb.checked = !enabled; // 失败回滚
  } catch {
    cb.checked = !enabled;
  } finally {
    cb.disabled = false;
  }
});

// ===== 连接健康 =====
const healthEl = document.getElementById("connector-health");

async function loadHealth() {
  healthEl.innerHTML = "<p class='muted'>检测中...</p>";
  try {
    const res = await fetch("/api/health/status");
    if (!res.ok) {
      healthEl.innerHTML = "<p class='muted'>检测失败（需登录）</p>";
      return;
    }
    const data = await res.json();
    healthEl.innerHTML = "";
    for (const check of data.checks || []) {
      const item = document.createElement("div");
      item.className = "health-item";
      item.innerHTML =
        "<span class='health-dot " + (check.ok ? "ok" : "bad") + "'></span>" +
        "<span class='health-name'></span>" +
        "<span class='health-detail'></span>";
      item.querySelector(".health-name").textContent = check.name;
      item.querySelector(".health-detail").textContent = check.detail || "";
      healthEl.appendChild(item);
    }
    const footer = document.createElement("p");
    footer.className = "muted small";
    footer.textContent = "检测于 " + new Date(data.checkedAt).toLocaleTimeString("zh-CN", { hour12: false });
    healthEl.appendChild(footer);
  } catch (err) {
    healthEl.innerHTML = "<p class='muted'>检测异常：" + escapeHtml(err.message) + "</p>";
  }
}

// ===== 确认队列 =====
const queueEl = document.getElementById("confirm-queue");

async function refreshQueue() {
  try {
    const res = await fetch("/api/queue/pending");
    if (!res.ok) return;
    const data = await res.json();
    const items = data.items || [];
    if (!items.length) {
      queueEl.innerHTML = "<p class='muted'>无待确认操作</p>";
      return;
    }
    queueEl.innerHTML = "";
    for (const evt of items.slice(0, 8)) {
      const row = document.createElement("div");
      row.className = "queue-item";
      row.innerHTML =
        "<span class='queue-path'></span>" +
        "<span class='queue-reason'></span>" +
        "<button class='btn-mini' data-organize data-id='" + escapeHtml(evt.id) + "'>整理</button>";
      row.querySelector(".queue-path").textContent = evt.path || evt.id;
      row.querySelector(".queue-reason").textContent =
        evt.payload?.error || (evt.status === "failed" ? "整理失败" : "待处理");
      queueEl.appendChild(row);
    }
  } catch {
    // 保留上次内容
  }
}

queueEl.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-organize]");
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = "整理中";
  try {
    await fetch(`/api/events/${encodeURIComponent(btn.dataset.id)}/organize`, { method: "POST" });
  } catch {
    // 忽略
  } finally {
    refreshQueue();
    refreshStats();
    loadHealth();
  }
});

// ===== 首屏加载历史事件 =====
async function loadRecentEvents() {
  try {
    const res = await fetch("/api/events/recent?limit=100");
    if (!res.ok) return;
    const data = await res.json();
    if (!data.ok) return;
    // 按时间从旧到新插入，最终最新在上（prepend 语义）
    const events = (data.events || []).slice().reverse();
    for (const evt of events) renderEvent(evt);
    if (!events.length) {
      listEl.innerHTML = "<p class='muted'>尚无事件。把文件丢进 inbox/ 目录即可触发。</p>";
    }
  } catch {
    // 忽略
  }
}

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(proto + "://" + location.host + "/ws");
  ws.onopen = () => {
    statusEl.textContent = "connected";
    statusEl.className = "ws-status ok";
  };
  ws.onmessage = (msg) => {
    try {
      const payload = JSON.parse(msg.data);
      if (payload.type === "hello") return;
      if (payload.type === "event") {
        renderEvent(payload.event);
        refreshStats();
        refreshQueue();
      } else if (payload.type === "event.update") {
        renderEvent(payload.event);
        refreshStats();
        refreshQueue();
      }
    } catch {
      // 非 JSON 消息忽略
    }
  };
  ws.onclose = () => {
    statusEl.textContent = "disconnected";
    statusEl.className = "ws-status off";
    setTimeout(connect, 2000);
  };
  ws.onerror = () => ws.close();
}

searchEl.addEventListener("input", () => applySourceFilter());

// ===== 事件源筛选：按 source 勾选过滤 =====
const sourceFilters = document.getElementById("source-filters");

function activeSources() {
  const checked = [];
  for (const cb of sourceFilters.querySelectorAll("input[type=checkbox]")) {
    if (cb.checked) checked.push(cb.value);
  }
  return checked;
}

function applySourceFilter() {
  const allowed = activeSources();
  const keyword = searchEl.value.trim().toLowerCase();
  for (const row of listEl.querySelectorAll(".event-row")) {
    const source = row.dataset.source || "";
    // 未在筛选列表中的来源（后续新增）默认显示，避免被永久隐藏
    const known = ["fs", "git", "github", "notion", "schedule"];
    const sourceOk = !known.includes(source) || allowed.includes(source);
    const keywordOk = !keyword || row.textContent.toLowerCase().includes(keyword);
    row.style.display = sourceOk && keywordOk ? "" : "none";
  }
}

sourceFilters.addEventListener("change", applySourceFilter);

// 首屏一次性加载
loadRecentEvents();
refreshStats();
loadRules();
loadHealth();
refreshQueue();

// 实时连接
connect();

// 定期刷新（健康 30s、统计 15s），页面隐藏时暂停以省资源
setInterval(() => {
  if (document.hidden) return;
  loadHealth();
}, 30000);
setInterval(() => {
  if (document.hidden) return;
  refreshStats();
}, 15000);

if (openConnectorsByUrl) loadConnectors();

// URL 参数 ?panel=rule-form 可默认打开新建规则抽屉，便于预览与调试
// ?panel=settings 与 ?view=workspaces 在文件末尾处理（相关代码在其后声明，避免 TDZ）
const urlPanel = new URLSearchParams(location.search).get("panel");
if (urlPanel === "rule-form") {
  ruleFormOverlay.hidden = false;
}

// ===== 用户态显示 =====
document.getElementById("user-avatar").textContent = (currentUser.email[0] || "?").toUpperCase();
document.getElementById("user-email").textContent = currentUser.email;
const roleEl = document.getElementById("user-role");
const isAdmin = currentUser.role === "admin" && !isFrozen;
if (isAdmin) {
  roleEl.hidden = false;
  document.getElementById("admin-btn").hidden = false;
}
if (isFrozen) {
  document.getElementById("frozen-banner").hidden = false;
  document.getElementById("feedback-intro").textContent = "你的账户已被冻结。可在此提交申诉，管理员会收到你的反馈。";
}

// 退出登录
document.getElementById("logout-btn").addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" });
  location.href = "/login.html";
});

// ===== 反馈抽屉 =====
const feedbackOverlay = document.getElementById("feedback-overlay");
const feedbackBtn = document.getElementById("feedback-btn");
const feedbackClose = document.getElementById("feedback-close");
const frozenFeedbackBtn = document.getElementById("frozen-feedback-btn");
const feedbackContent = document.getElementById("feedback-content");
const feedbackType = document.getElementById("feedback-type");
const feedbackMessage = document.getElementById("feedback-message");
const myFeedbackList = document.getElementById("my-feedback-list");

function openFeedback() {
  feedbackOverlay.hidden = false;
  if (isFrozen) feedbackType.value = "appeal";
  loadMyFeedback();
}
feedbackBtn.addEventListener("click", openFeedback);
frozenFeedbackBtn.addEventListener("click", openFeedback);
feedbackClose.addEventListener("click", () => { feedbackOverlay.hidden = true; });
feedbackOverlay.addEventListener("click", (e) => { if (e.target === feedbackOverlay) feedbackOverlay.hidden = true; });

function feedbackItemHtml(item) {
  const date = new Date(item.createdAt).toLocaleString("zh-CN", { hour12: false });
  const typeTag = item.type === "appeal" ? "<span class='tag appeal-tag'>申诉</span>" : "<span class='tag'>" + escapeHtml(item.type) + "</span>";
  const frozenTag = item.fromFrozen ? "<span class='tag frozen-tag'>冻结时提交</span>" : "";
  return "<div class='feedback-item'>" +
    "<div class='feedback-item-head'><strong>" + escapeHtml(item.userEmail) + "</strong>" + typeTag + frozenTag + "<span>" + date + "</span></div>" +
    "<p>" + escapeHtml(item.content) + "</p>" +
    "<div class='feedback-item-head'><span>状态：" + escapeHtml(item.status) + "</span></div>" +
    "</div>";
}

async function loadMyFeedback() {
  myFeedbackList.innerHTML = "<p class='muted'>加载中...</p>";
  try {
    const res = await fetch("/api/feedback/mine");
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "加载失败");
    myFeedbackList.innerHTML = data.items.length ? data.items.map(feedbackItemHtml).join("") : "<p class='muted'>暂无反馈记录</p>";
  } catch (err) {
    myFeedbackList.innerHTML = "<p class='muted'>加载失败：" + escapeHtml(err.message) + "</p>";
  }
}

document.getElementById("feedback-submit").addEventListener("click", async () => {
  const content = feedbackContent.value.trim();
  if (!content) { feedbackMessage.textContent = "请填写反馈内容"; feedbackMessage.className = "message show error"; return; }
  try {
    const res = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: feedbackType.value, content })
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "提交失败");
    feedbackContent.value = "";
    feedbackMessage.textContent = "反馈已提交，管理员会收到。";
    feedbackMessage.className = "message show success";
    loadMyFeedback();
  } catch (err) {
    feedbackMessage.textContent = "提交失败：" + err.message;
    feedbackMessage.className = "message show error";
  }
});

// ===== 管理抽屉 =====
const adminOverlay = document.getElementById("admin-overlay");
const adminClose = document.getElementById("admin-close");
const adminUsersList = document.getElementById("admin-users-list");
const adminFeedbackList = document.getElementById("admin-feedback-list");

document.getElementById("admin-btn").addEventListener("click", () => {
  adminOverlay.hidden = false;
  loadAdminUsers();
});
adminClose.addEventListener("click", () => { adminOverlay.hidden = true; });
adminOverlay.addEventListener("click", (e) => { if (e.target === adminOverlay) adminOverlay.hidden = true; });

document.querySelectorAll("[data-admin-tab]").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll("[data-admin-tab]").forEach((t) => t.classList.toggle("active", t === tab));
    const isUsers = tab.dataset.adminTab === "users";
    document.getElementById("admin-users-view").hidden = !isUsers;
    document.getElementById("admin-feedback-view").hidden = isUsers;
    if (isUsers) loadAdminUsers(); else loadAdminFeedback();
  });
});

async function loadAdminUsers() {
  adminUsersList.innerHTML = "<p class='muted'>加载中...</p>";
  try {
    const res = await fetch("/api/admin/users");
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "加载失败");
    adminUsersList.innerHTML = data.users.length ? data.users.map((u) => {
      const date = new Date(u.createdAt).toLocaleString("zh-CN", { hour12: false });
      const p = u.purpose || {};
      const frozenTag = u.frozen ? "<span class='tag frozen-tag'>已冻结</span>" : "";
      const adminTag = u.role === "admin" ? "<span class='tag admin-tag'>管理员</span>" : "";
      const action = u.email === currentUser.email
        ? "<span class='muted small'>（你自己）</span>"
        : "<button class='btn-sm' data-user-id='" + escapeHtml(u.id) + "' data-frozen='" + (u.frozen ? "false" : "true") + "'>" + (u.frozen ? "解冻" : "冻结") + "</button>";
      return "<div class='admin-item'>" +
        "<div class='admin-item-head'><strong>" + escapeHtml(u.email) + "</strong>" + adminTag + frozenTag + "<span>" + date + "</span></div>" +
        "<p><b>用途：</b>" + escapeHtml(p.scenario || "-") + " · " + escapeHtml(p.source || "-") + "</p>" +
        "<p><b>描述：</b>" + escapeHtml(p.description || "-") + "</p>" +
        "<div class='connector-actions'>" + action + "</div>" +
        "</div>";
    }).join("") : "<p class='muted'>暂无用户</p>";

    adminUsersList.querySelectorAll("button[data-user-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await fetch("/api/admin/users/" + encodeURIComponent(btn.dataset.userId) + "/freeze", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ frozen: btn.dataset.frozen === "true" })
          });
          const data = await res.json();
          if (!data.ok) throw new Error(data.error || "操作失败");
          loadAdminUsers();
        } catch (err) { alert("操作失败：" + err.message); }
      });
    });
  } catch (err) {
    adminUsersList.innerHTML = "<p class='muted'>加载失败：" + escapeHtml(err.message) + "</p>";
  }
}

async function loadAdminFeedback() {
  adminFeedbackList.innerHTML = "<p class='muted'>加载中...</p>";
  try {
    const res = await fetch("/api/admin/feedback");
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "加载失败");
    adminFeedbackList.innerHTML = data.items.length ? data.items.map((item) => {
      const date = new Date(item.createdAt).toLocaleString("zh-CN", { hour12: false });
      const typeTag = item.type === "appeal" ? "<span class='tag appeal-tag'>申诉</span>" : "<span class='tag'>" + escapeHtml(item.type) + "</span>";
      const frozenTag = item.fromFrozen ? "<span class='tag frozen-tag'>冻结时提交</span>" : "";
      return "<div class='admin-item'>" +
        "<div class='admin-item-head'><strong>反馈人：" + escapeHtml(item.userEmail) + "</strong>" + typeTag + frozenTag + "<span>" + date + "</span></div>" +
        "<p>" + escapeHtml(item.content) + "</p>" +
        "<div class='connector-actions'><span class='muted small'>状态：" + escapeHtml(item.status) + "</span></div>" +
        "</div>";
    }).join("") : "<p class='muted'>暂无反馈</p>";
  } catch (err) {
    adminFeedbackList.innerHTML = "<p class='muted'>加载失败：" + escapeHtml(err.message) + "</p>";
  }
}

// Escape 关闭所有抽屉
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    feedbackOverlay.hidden = true;
    adminOverlay.hidden = true;
  }
});

// ===== 账户设置：头像 / 昵称 / 改密码 =====
const profileAvatarImg = document.getElementById("profile-avatar-img");
const profileAvatarFallback = document.getElementById("profile-avatar-fallback");
const avatarPickBtn = document.getElementById("avatar-pick-btn");
const avatarFileInput = document.getElementById("avatar-file");
const profileNameInput = document.getElementById("profile-name");
const profileNameSave = document.getElementById("profile-name-save");
const profileNameMessage = document.getElementById("profile-name-message");
const pwdOldInput = document.getElementById("pwd-old");
const pwdNewInput = document.getElementById("pwd-new");
const pwdSaveBtn = document.getElementById("pwd-save");
const pwdMessage = document.getElementById("pwd-message");

function renderProfileAvatar() {
  if (currentUser.avatar) {
    profileAvatarImg.src = currentUser.avatar;
    profileAvatarImg.hidden = false;
    profileAvatarFallback.style.display = "none";
  } else {
    profileAvatarImg.hidden = true;
    profileAvatarImg.removeAttribute("src");
    profileAvatarFallback.style.display = "inline-flex";
    profileAvatarFallback.textContent = (currentUser.displayName || currentUser.email[0] || "?").toUpperCase();
  }
}

function renderProfileSection() {
  renderProfileAvatar();
  profileNameInput.value = currentUser.displayName || "";
}

// 设置抽屉打开时填充账户区
settingsBtn.addEventListener("click", () => {
  renderProfileSection();
});

avatarPickBtn.addEventListener("click", () => avatarFileInput.click());

// 前端压缩：读图 → canvas 缩到 128px → PNG dataURL 上传
avatarFileInput.addEventListener("change", () => {
  const file = avatarFileInput.files?.[0];
  avatarFileInput.value = ""; // 允许重复选择同一文件
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = async () => {
      const size = 128;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const g = canvas.getContext("2d");
      // 居中裁剪成方形再缩放
      const side = Math.min(img.width, img.height);
      g.drawImage(
        img,
        (img.width - side) / 2, (img.height - side) / 2, side, side,
        0, 0, size, size
      );
      const dataUrl = canvas.toDataURL("image/png");
      avatarPickBtn.disabled = true;
      avatarPickBtn.textContent = "上传中";
      try {
        const res = await fetch("/api/auth/avatar", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ image: dataUrl })
        });
        const data = await res.json();
        if (data.ok) {
          currentUser.avatar = data.avatar;
          renderProfileAvatar();
          // 顶栏用户头像同步刷新
          updateUserChip();
        } else {
          alert("头像上传失败：" + (data.error || "未知错误"));
        }
      } catch (err) {
        alert("头像上传异常：" + err.message);
      } finally {
        avatarPickBtn.disabled = false;
        avatarPickBtn.textContent = "上传头像";
      }
    };
    img.onerror = () => alert("图片读取失败");
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
});

profileNameSave.addEventListener("click", async () => {
  profileNameMessage.className = "message";
  profileNameMessage.textContent = "";
  profileNameSave.disabled = true;
  try {
    const res = await fetch("/api/auth/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: profileNameInput.value.trim() })
    });
    const data = await res.json();
    if (data.ok) {
      currentUser.displayName = data.user.displayName;
      profileNameMessage.className = "message ok";
      profileNameMessage.textContent = "已保存";
      updateUserChip();
      setTimeout(() => { profileNameMessage.textContent = ""; }, 2000);
    } else {
      profileNameMessage.className = "message err";
      profileNameMessage.textContent = data.error || "保存失败";
    }
  } catch (err) {
    profileNameMessage.className = "message err";
    profileNameMessage.textContent = "网络异常：" + err.message;
  } finally {
    profileNameSave.disabled = false;
  }
});

pwdSaveBtn.addEventListener("click", async () => {
  pwdMessage.className = "message";
  pwdMessage.textContent = "";
  pwdSaveBtn.disabled = true;
  try {
    const res = await fetch("/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ oldPassword: pwdOldInput.value, newPassword: pwdNewInput.value })
    });
    const data = await res.json();
    if (data.ok) {
      pwdMessage.className = "message ok";
      pwdMessage.textContent = "密码已修改，下次登录请用新密码";
      pwdOldInput.value = "";
      pwdNewInput.value = "";
    } else {
      pwdMessage.className = "message err";
      pwdMessage.textContent = data.error || "修改失败";
    }
  } catch (err) {
    pwdMessage.className = "message err";
    pwdMessage.textContent = "网络异常：" + err.message;
  } finally {
    pwdSaveBtn.disabled = false;
  }
});

// 顶栏用户 chip 同步昵称/头像
function updateUserChip() {
  const avatarEl = document.getElementById("user-avatar");
  const emailEl = document.getElementById("user-email");
  if (currentUser.avatar) {
    avatarEl.style.backgroundImage = "url(" + currentUser.avatar + ")";
    avatarEl.style.backgroundSize = "cover";
    avatarEl.style.backgroundPosition = "center";
    avatarEl.textContent = "";
  } else {
    avatarEl.style.backgroundImage = "";
    avatarEl.textContent = (currentUser.displayName || currentUser.email[0] || "?").toUpperCase();
  }
  emailEl.textContent = currentUser.displayName ? currentUser.displayName + " · " + currentUser.email : currentUser.email;
}
updateUserChip();

// ===== 规则表单：模型档位下拉 =====
const ruleModelSelect = document.getElementById("rule-model");

async function loadModelOptions() {
  try {
    const res = await fetch("/api/models");
    if (!res.ok) return;
    const data = await res.json();
    if (!data.ok) return;
    // 清空后重建（保留第一个「不用模型」选项）
    ruleModelSelect.innerHTML = "<option value=\"\">不用模型 — 纯本地确定性整理</option>";
    for (const p of data.profiles) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.id + " · " + p.provider + " " + p.model + (p.available ? "" : "（key 未配置，创建后事件会标记失败）") + (p.default ? " · 默认" : "");
      ruleModelSelect.appendChild(opt);
    }
  } catch {
    // 下拉保持只有「不用模型」
  }
}
loadModelOptions();
ruleAddBtn.addEventListener("click", () => { loadModelOptions(); }); // 每次打开时刷新可用性

// 规则创建提交体带 modelProfile
// （在原提交逻辑中带上模型字段）

// ===== 工作区视图 =====
const wsView = document.getElementById("ws-view");
const wsBtn = document.getElementById("workspaces-btn");
const wsBackBtn = document.getElementById("ws-back-btn");
const wsListEl = document.getElementById("ws-list");
const wsDetailEl = document.getElementById("ws-detail");
const wsAddBtn = document.getElementById("ws-add-btn");
const wsFormOverlay = document.getElementById("ws-form-overlay");
const wsFormClose = document.getElementById("ws-form-close");
const wsFormSubmit = document.getElementById("ws-form-submit");
const wsFormMessage = document.getElementById("ws-form-message");
const wsNameInput = document.getElementById("ws-name");
const wsDescInput = document.getElementById("ws-desc");
const wsRepoInput = document.getElementById("ws-repo");

let currentWsId = null;
let wsCache = [];
let rulesCache = [];

function wsDetailPlaceholder() {
  wsDetailEl.innerHTML =
    "<section class='panel ws-detail-panel'><h2>选择一个工作区</h2>" +
    "<p class='muted'>左侧选择或新建工作区，查看其中归类的自动化规则。</p></section>";
}

function openWorkspaceView() {
  wsView.hidden = false;
  loadWorkspaces();
}

wsBtn.addEventListener("click", openWorkspaceView);
wsBackBtn.addEventListener("click", () => {
  wsView.hidden = true;
});

async function loadWorkspaces() {
  wsListEl.innerHTML = "<p class='muted'>加载中...</p>";
  try {
    const [wsRes, ruleRes] = await Promise.all([fetch("/api/workspaces"), fetch("/api/rules")]);
    const wsData = await wsRes.json();
    const ruleData = await ruleRes.json();
    if (!wsData.ok) throw new Error(wsData.error || "加载失败");
    wsCache = wsData.workspaces;
    rulesCache = ruleData.ok ? ruleData.rules : [];

    if (!wsCache.length) {
      wsListEl.innerHTML = "<p class='muted small'>还没有工作区，点右上角「+ 新建」创建一个。</p>";
      wsDetailPlaceholder();
      return;
    }
    wsListEl.innerHTML = "";
    for (const ws of wsCache) {
      const btn = document.createElement("button");
      btn.className = "ws-item" + (ws.id === currentWsId ? " active" : "");
      btn.dataset.wsId = ws.id;
      const repoBadge = ws.repoUrl ? " · 仓库已绑定" : "";
      btn.innerHTML =
        "<span class='ws-name'>" + escapeHtml(ws.name) + "</span>" +
        "<span class='ws-meta'>" + ws.ruleIds.length + " 条自动化" + repoBadge + "</span>";
      btn.addEventListener("click", () => {
        currentWsId = ws.id;
        renderWsList();
        renderWsDetail(ws);
      });
      wsListEl.appendChild(btn);
    }
    // 保持当前选中，或自动选第一个
    if (!currentWsId || !wsCache.some((w) => w.id === currentWsId)) {
      currentWsId = wsCache[0].id;
      renderWsList();
      renderWsDetail(wsCache[0]);
    }
  } catch (err) {
    wsListEl.innerHTML = "<p class='muted'>加载失败：" + escapeHtml(err.message) + "</p>";
  }
}

function renderWsList() {
  for (const btn of wsListEl.querySelectorAll(".ws-item")) {
    btn.classList.toggle("active", btn.dataset.wsId === currentWsId);
  }
}

function ruleById(id) {
  return rulesCache.find((r) => r.id === id) || null;
}

function renderWsDetail(ws) {
  const repoLink = ws.repoUrl
    ? "<a class='ws-repo-link' href='" + escapeHtml(ws.repoUrl) + "' target='_blank' rel='noopener'>" + escapeHtml(ws.repoUrl) + "</a>"
    : "<p class='muted small'>未绑定仓库地址。</p>";
  const descLine = ws.description ? "<p class='muted'>" + escapeHtml(ws.description) + "</p>" : "";

  const rows = ws.ruleIds.map((rid) => {
    const rule = ruleById(rid);
    const name = rule ? rule.name : rid + "（已删除）";
    const actionChip = "<span class='ws-rule-chip'>" + escapeHtml(rule?.actionType || "?") + "</span>";
    const modelChip = rule?.modelProfile ? "<span class='ws-rule-chip'>模型 " + escapeHtml(rule.modelProfile) + "</span>" : "";
    const statusChip = rule ? "<span class='ws-rule-chip'>" + (rule.enabled ? "启用中" : "已停用") + "</span>" : "";
    const del = "<button class='rule-del' data-ws-rule-del='" + escapeHtml(rid) + "' title='从工作区移出'>×</button>";
    return "<div class='ws-rule-row'>" +
      "<span class='ws-rule-name'>" + escapeHtml(name) + "</span>" +
      actionChip + modelChip + statusChip + del +
      "</div>";
  }).join("");

  const addable = rulesCache.filter((r) => !ws.ruleIds.includes(r.id));
  const options = addable.map((r) =>
    "<option value='" + escapeHtml(r.id) + "'>" + escapeHtml(r.name) + "（" + escapeHtml(r.actionType || r.kind) + "）</option>"
  ).join("");

  wsDetailEl.innerHTML =
    "<section class='panel ws-detail-panel'>" +
    "<div class='ws-detail-head'><h2>" + escapeHtml(ws.name) + "</h2>" +
    "<button class='btn-mini' id='ws-del-btn'>删除工作区</button></div>" +
    descLine + repoLink +
    "<div class='ws-rules'><h3 style='margin:14px 0 4px;'>自动化规则（" + ws.ruleIds.length + "）</h3>" +
    (rows || "<p class='muted'>还没有归类任何自动化规则。</p>") +
    "</div>" +
    "<div class='ws-add-rule-row'>" +
    "<select id='ws-add-rule-select'>" +
    (options ? options : "<option value=''>没有可加入的规则</option>") +
    "</select>" +
    "<button class='btn-mini primary' id='ws-add-rule-btn'>加入</button>" +
    "</div>" +
    "<p class='muted small' style='margin-top:10px;'>工作区只是规则的组织视图：移出/删除不会停用规则本身，规则仍在左侧「规则开关」中生效。</p>" +
    "</section>";

  // 从工作区移出规则
  for (const btn of wsDetailEl.querySelectorAll("[data-ws-rule-del]")) {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await fetch("/api/workspaces/" + encodeURIComponent(ws.id) + "/rules/" + encodeURIComponent(btn.dataset.wsRuleDel), { method: "DELETE" });
        loadWorkspaces();
      } catch (err) {
        alert("移出失败：" + err.message);
        btn.disabled = false;
      }
    });
  }

  // 加入规则
  wsDetailEl.querySelector("#ws-add-rule-btn").addEventListener("click", async () => {
    const sel = wsDetailEl.querySelector("#ws-add-rule-select");
    if (!sel.value) return;
    try {
      const res = await fetch("/api/workspaces/" + encodeURIComponent(ws.id) + "/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ruleId: sel.value })
      });
      const data = await res.json();
      if (!data.ok) alert("加入失败：" + (data.error || "未知错误"));
      loadWorkspaces();
    } catch (err) {
      alert("加入异常：" + err.message);
    }
  });

  // 删除工作区
  wsDetailEl.querySelector("#ws-del-btn").addEventListener("click", async () => {
    if (!confirm("删除工作区「" + ws.name + "」？其中的规则不会被删除，只会失去归类。")) return;
    try {
      await fetch("/api/workspaces/" + encodeURIComponent(ws.id), { method: "DELETE" });
      currentWsId = null;
      wsDetailPlaceholder();
      loadWorkspaces();
    } catch (err) {
      alert("删除失败：" + err.message);
    }
  });
}

wsAddBtn.addEventListener("click", () => {
  wsFormMessage.className = "message";
  wsFormMessage.textContent = "";
  wsFormOverlay.hidden = false;
});
wsFormClose.addEventListener("click", () => { wsFormOverlay.hidden = true; });
wsFormOverlay.addEventListener("click", (event) => {
  if (event.target === wsFormOverlay) wsFormOverlay.hidden = true;
});

wsFormSubmit.addEventListener("click", async () => {
  wsFormSubmit.disabled = true;
  try {
    const res = await fetch("/api/workspaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: wsNameInput.value.trim(),
        description: wsDescInput.value.trim(),
        repoUrl: wsRepoInput.value.trim()
      })
    });
    const data = await res.json();
    if (data.ok) {
      wsFormMessage.className = "message ok";
      wsFormMessage.textContent = "已创建：" + data.workspace.name;
      wsNameInput.value = "";
      wsDescInput.value = "";
      wsRepoInput.value = "";
      currentWsId = data.workspace.id;
      setTimeout(() => {
        wsFormOverlay.hidden = true;
        loadWorkspaces();
      }, 600);
    } else {
      wsFormMessage.className = "message err";
      wsFormMessage.textContent = data.error || "创建失败";
    }
  } catch (err) {
    wsFormMessage.className = "message err";
    wsFormMessage.textContent = "网络异常：" + err.message;
  } finally {
    wsFormSubmit.disabled = false;
  }
});

// Escape 也能关工作区新建抽屉
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") wsFormOverlay.hidden = true;
});


// URL 参数 ?view=workspaces：直接进入工作区视图（放文件末尾，避免 TDZ）
if (new URLSearchParams(location.search).get("view") === "workspaces") {
  openWorkspaceView();
}

// URL 参数调试入口（放文件末尾避免 TDZ）：?panel=settings 打开设置抽屉
if (urlPanel === "settings") {
  settingsOverlay.hidden = false;
  renderProfileSection();
}

// ?panel=ws-form：在工作区视图里打开新建抽屉，验证叠层顺序（调试用）
if (urlPanel === "ws-form") {
  openWorkspaceView();
  wsFormOverlay.hidden = false;
}

// ===== 设置里的模型档位管理 =====
const modelListEl = document.getElementById("model-profiles-list");
const modelFormEl = document.getElementById("model-form");
const modelFormTitle = document.getElementById("model-form-title");
const mfId = document.getElementById("mf-id");
const mfProvider = document.getElementById("mf-provider");
const mfBaseUrl = document.getElementById("mf-baseurl");
const mfModel = document.getElementById("mf-model");
const mfKey = document.getElementById("mf-key");
const mfMessage = document.getElementById("mf-message");
const mfSave = document.getElementById("mf-save");
const mfCancel = document.getElementById("mf-cancel");
const modelAddBtn = document.getElementById("model-add-btn");

const PROVIDER_URLS = {
  "openai-compatible": "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  ollama: "http://127.0.0.1:11434"
};

let modelProfiles = [];
let editingModelId = null; // null=新增，否则为编辑中的档位 id

async function loadModelProfiles() {
  if (!modelListEl) return;
  modelListEl.innerHTML = "<p class='muted'>加载中...</p>";
  try {
    const res = await fetch("/api/model-profiles");
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "加载失败");
    modelProfiles = data.profiles || [];
    if (!modelProfiles.length) {
      modelListEl.innerHTML = "<p class='muted small'>还没有模型档位，点「+ 新增」配置一个。</p>";
      return;
    }
    modelListEl.innerHTML = "";
    for (const p of modelProfiles) {
      const card = document.createElement("div");
      card.className = "model-profile-card";
      const keyText = p.needsKey
        ? (p.keyConfigured ? "Key 已配置 " + escapeHtml(p.keyPreview) : "Key 未配置")
        : "本地服务，无需 Key";
      const keyClass = p.needsKey && !p.keyConfigured ? "cfg-warn" : "cfg-ok";
      card.innerHTML =
        "<div class='model-card-head'>" +
          "<strong>" + escapeHtml(p.id) + "</strong>" +
          (p.default ? "<span class='ws-rule-chip'>默认</span>" : "") +
          (p.builtin ? "<span class='ws-rule-chip'>内置</span>" : "") +
        "</div>" +
        "<div class='model-card-detail'>" +
          escapeHtml(p.provider) + " · " + escapeHtml(p.model || "(未设模型名)") +
          (p.baseURL ? "<br><span class='muted small'>" + escapeHtml(p.baseURL) + "</span>" : "") +
        "</div>" +
        "<div class='model-card-key " + keyClass + "'>" + keyText + "</div>" +
        "<div class='model-card-actions'>" +
          "<button class='btn-mini' data-model-setdefault='" + escapeHtml(p.id) + "' " + (p.default ? "disabled" : "") + ">设为默认</button>" +
          "<button class='btn-mini' data-model-edit='" + escapeHtml(p.id) + "'>编辑</button>" +
          "<button class='btn-mini' data-model-delete='" + escapeHtml(p.id) + "'>删除</button>" +
        "</div>";
      modelListEl.appendChild(card);
    }
  } catch (err) {
    modelListEl.innerHTML = "<p class='muted'>加载失败：" + escapeHtml(err.message) + "</p>";
  }
}

function openModelForm(p) {
  mfMessage.className = "message";
  mfMessage.textContent = "";
  editingModelId = p ? p.id : null;
  modelFormTitle.textContent = p ? "编辑档位：" + p.id : "新增模型档位";
  mfId.value = p ? p.id : "";
  mfId.disabled = Boolean(p);
  mfProvider.value = p ? p.provider : "openai-compatible";
  mfBaseUrl.value = p ? p.baseURL : PROVIDER_URLS["openai-compatible"];
  mfModel.value = p ? p.model : "";
  mfKey.value = "";
  modelFormEl.hidden = false;
  if (p) mfModel.focus();
  else mfId.focus();
}

modelAddBtn?.addEventListener("click", () => openModelForm(null));
mfCancel?.addEventListener("click", () => { modelFormEl.hidden = true; });

mfProvider?.addEventListener("change", () => {
  if (!editingModelId) mfBaseUrl.value = PROVIDER_URLS[mfProvider.value] || "";
});

mfSave?.addEventListener("click", async () => {
  mfSave.disabled = true;
  mfMessage.className = "message";
  mfMessage.textContent = "保存中...";
  const payload = {
    provider: mfProvider.value,
    baseURL: mfBaseUrl.value.trim(),
    model: mfModel.value.trim(),
    apiKey: mfKey.value.trim()
  };
  const url = editingModelId ? "/api/model-profiles/" + encodeURIComponent(editingModelId) : "/api/model-profiles";
  const method = editingModelId ? "PUT" : "POST";
  if (!editingModelId) payload.id = mfId.value.trim();
  try {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.ok) {
      mfMessage.className = "message ok";
      mfMessage.textContent = "已保存";
      setTimeout(() => {
        modelFormEl.hidden = true;
        loadModelProfiles();
        loadModelOptions(); // 同步刷新规则下拉里的档位
      }, 600);
    } else {
      mfMessage.className = "message err";
      mfMessage.textContent = data.error || "保存失败";
    }
  } catch (err) {
    mfMessage.className = "message err";
    mfMessage.textContent = "网络异常：" + err.message;
  } finally {
    mfSave.disabled = false;
  }
});

modelListEl?.addEventListener("click", async (event) => {
  const editBtn = event.target.closest("[data-model-edit]");
  if (editBtn) {
    const p = modelProfiles.find((x) => x.id === editBtn.dataset.modelEdit);
    if (p) openModelForm(p);
    return;
  }
  const setBtn = event.target.closest("[data-model-setdefault]");
  if (setBtn) {
    setBtn.disabled = true;
    try {
      await fetch("/api/model-profiles/" + encodeURIComponent(setBtn.dataset.modelSetdefault) + "/default", { method: "PUT" });
      loadModelProfiles();
    } catch (err) {
      alert("设置默认失败：" + err.message);
      setBtn.disabled = false;
    }
    return;
  }
  const delBtn = event.target.closest("[data-model-delete]");
  if (delBtn) {
    const id = delBtn.dataset.modelDelete;
    if (!confirm("删除模型档位「" + id + "」？已有规则使用时会阻止删除。")) return;
    delBtn.disabled = true;
    try {
      const res = await fetch("/api/model-profiles/" + encodeURIComponent(id), { method: "DELETE" });
      const data = await res.json();
      if (!data.ok) alert("删除失败：" + (data.error || "未知错误"));
      loadModelProfiles();
      loadModelOptions();
    } catch (err) {
      alert("删除异常：" + err.message);
      delBtn.disabled = false;
    }
  }
});

// 打开设置时刷新模型列表（管理入口只在设置里）
settingsBtn?.addEventListener("click", () => { loadModelProfiles(); });
if (urlPanel === "settings") loadModelProfiles();
