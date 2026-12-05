// 面板前端入口：主题设置、WebSocket 连接与实时事件流渲染（Phase 0 空壳）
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
  if (event.key === "Escape") settingsOverlay.hidden = true;
});

applyTheme(getStoredTheme());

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
