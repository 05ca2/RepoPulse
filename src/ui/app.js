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
    const res = await fetch("/api/connectors");
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    renderConnectors(data.connectors || []);
  } catch (err) {
    connectorsList.innerHTML = "<p class='muted'>加载失败：" + escapeHtml(err.message) + "</p>";
  }
}

function renderConnectors(list) {
  connectorsList.innerHTML = "";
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

    let action = "";
    if (c.id === "github") {
      action = online
        ? "<button class='btn-sm' data-action='refresh'>刷新状态</button>"
        : "<button class='btn-sm primary' data-action='connect'>连接仓库</button>";
    } else if (c.id === "obsidian") {
      action = "<button class='btn-sm' data-action='help'>配置说明</button>";
    } else if (c.id === "notion" || c.id === "mail") {
      action = "<button class='btn-sm' data-action='help'>配置说明</button>";
    }

    card.innerHTML =
      "<svg class='connector-icon' viewBox='0 0 24 24' fill='" + escapeHtml(c.color) + "'><path d='" + escapeHtml(c.icon) + "'/></svg>" +
      "<div class='connector-main'>" +
        "<div class='connector-title'><span class='connector-dot " + dotClass + "'></span>" +
          escapeHtml(c.name) + " <span class='connector-status'>" + statusText + "</span></div>" +
        "<p class='connector-desc'>" + escapeHtml(c.description) + "</p>" +
        "<p class='connector-desc'>" + escapeHtml(c.detail || "") + "</p>" +
        (meta ? "<p class='connector-meta'>" + meta + "</p>" : "") +
        (action ? "<div class='connector-actions'>" + action + "</div>" : "") +
      "</div>";

    card.addEventListener("click", async (event) => {
      const btn = event.target.closest("button[data-action]");
      if (!btn) return;
      const act = btn.dataset.action;
      if (act === "refresh") {
        loadConnectors();
      } else if (act === "connect") {
        try {
          const res = await fetch("/api/connectors/github/connect", { method: "POST" });
          const data = await res.json();
          alert(data.hint || "请在终端运行 gh auth login");
        } catch (err) {
          alert("连接失败：" + err.message);
        }
      } else if (act === "help") {
        const helps = {
          obsidian: "在项目根目录 .env 中配置：\nOBSIDIAN_VAULT_PATH=你的vault路径\nOBSIDIAN_API_KEY=Local REST API 的 key（可选，用于写回）\n并在 config/connectors.yaml 中把 obsidian.enabled 设为 true。\n写回仅允许 Inbox/ 与 Research/ 目录，禁止写 .obsidian/。",
          notion: "在 .env 中配置 NOTION_TOKEN 与 NOTION_WEBHOOK_SECRET，在 config/connectors.yaml 把 notion.enabled 设为 true。Webhook 回调需公网 HTTPS（可用 cloudflared 隧道）。",
          mail: "在 .env 中配置 SMTP_URL、MAIL_FROM、MAIL_TO；备用通道用 SMTP_URL_BACKUP、MAIL_TO_BACKUP。通知兜底顺序见 config/notify.yaml。"
        };
        alert(helps[c.id] || "详见 config/connectors.yaml 与 .env.example");
      }
    });

    connectorsList.appendChild(card);
  }
}

function appendEvent(evt) {
  const empty = listEl.querySelector(".muted");
  if (empty) empty.remove();
  const row = document.createElement("div");
  row.className = "event-row";
  row.dataset.source = evt.source || "";
  row.innerHTML = "<span class='ts'></span><span class='type'></span><span class='path'></span><span class='status'></span>";
  row.querySelector(".ts").textContent = new Date(evt.ts || Date.now()).toLocaleTimeString("zh-CN", { hour12: false });
  row.querySelector(".type").textContent = evt.type || "unknown";
  row.querySelector(".path").textContent = evt.path || "-";
  row.querySelector(".status").textContent = evt.status || "pending";
  row.querySelector(".status").className = "status s-" + (evt.status || "pending");
  listEl.prepend(row);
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
      if (payload.type === "event") appendEvent(payload.event);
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

searchEl.addEventListener("input", () => {
  const keyword = searchEl.value.trim().toLowerCase();
  for (const row of listEl.querySelectorAll(".event-row")) {
    row.style.display = row.textContent.toLowerCase().includes(keyword) ? "" : "none";
  }
});

connect();

if (openConnectorsByUrl) loadConnectors();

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
