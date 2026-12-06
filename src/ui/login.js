// 登录注册页逻辑：主题同步、表单切换、注册问卷提交与登录跳转
const THEME_KEY = "repopulse.theme";
const media = window.matchMedia("(prefers-color-scheme: dark)");

function resolveTheme(mode) {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  return media.matches ? "dark" : "light";
}
function applyTheme() {
  const override = new URLSearchParams(location.search).get("theme");
  let stored = override === "light" || override === "dark" ? override : "system";
  if (stored === "system") {
    try { stored = localStorage.getItem(THEME_KEY) || "system"; } catch {}
  }
  document.documentElement.setAttribute("data-theme", resolveTheme(stored));
}
media.addEventListener("change", applyTheme);
applyTheme();
document.getElementById("theme-toggle").addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme");
  const next = current === "dark" ? "light" : "dark";
  try { localStorage.setItem(THEME_KEY, next); } catch {}
  applyTheme();
});

// 已登录则直接跳主面板
fetch("/api/auth/me").then((r) => r.json()).then((data) => {
  if (data.ok && !data.frozen) location.href = "/";
}).catch(() => {});

const tabs = document.querySelectorAll(".tab");
const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const messageEl = document.getElementById("message");

function showMessage(text, type) {
  messageEl.textContent = text;
  messageEl.className = "message show " + (type || "info");
}
function clearMessage() {
  messageEl.className = "message";
  messageEl.textContent = "";
}

// URL 参数 ?tab=register 默认打开注册页，便于预览
if (new URLSearchParams(location.search).get("tab") === "register") {
  tabs.forEach((t) => t.classList.toggle("active", t.dataset.mode === "register"));
  loginForm.hidden = true;
  registerForm.hidden = false;
}

tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    tabs.forEach((t) => t.classList.toggle("active", t === tab));
    const isLogin = tab.dataset.mode === "login";
    loginForm.hidden = !isLogin;
    registerForm.hidden = isLogin;
    clearMessage();
  });
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearMessage();
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;
  // 勾选则 30 天免登录（服务端同步设置 cookie 有效期）；不勾则关掉浏览器即失效
  const remember = document.getElementById("login-remember")?.checked ? 30 : 0;
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, rememberDays: remember })
    });
    const data = await res.json();
    if (!data.ok) { showMessage(data.error || "登录失败", "error"); return; }
    if (data.frozen) {
      showMessage("你的账户已被冻结。可在主面板提交反馈申诉，管理员会收到你的反馈。", "info");
      setTimeout(() => { location.href = "/?frozen=1"; }, 1200);
      return;
    }
    location.href = "/";
  } catch (err) {
    showMessage("网络错误：" + err.message, "error");
  }
});

registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearMessage();
  const payload = {
    email: document.getElementById("reg-email").value.trim(),
    password: document.getElementById("reg-password").value,
    purpose: {
      scenario: document.getElementById("reg-scenario").value,
      description: document.getElementById("reg-desc").value.trim(),
      source: document.getElementById("reg-source").value
    }
  };
  if (!payload.purpose.scenario) { showMessage("请填写用途问卷中的使用场景", "error"); return; }
  try {
    const res = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data.ok) { showMessage(data.error || "注册失败", "error"); return; }
    showMessage("注册成功，正在进入控制台...", "success");
    setTimeout(() => { location.href = "/"; }, 600);
  } catch (err) {
    showMessage("网络错误：" + err.message, "error");
  }
});
