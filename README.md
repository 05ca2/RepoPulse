# RepoPulse 仓库实时监听与多智能体自动化平台

> 开源仓库：https://github.com/05ca2/RepoPulse

本地运行的仓库实时监听 + 事件驱动自动化 + 多模型智能体系统。用户把未整理内容丢进 `inbox/`，平台自动感知、分派给对应角色的 agent、生成可读文件，并实时推送到桌面面板和邮箱。

## 已实现（Phase 1）

面板上的每个数字和开关都来自真实运行状态，没有占位文案：

| 功能 | 说明 |
| --- | --- |
| inbox 监听 | 用 chokidar 监听 `inbox/`，等文件写入稳定（800ms）后产出 `file.created` 事件 |
| 事件落盘 | 每条事件追加写入 `data/events.jsonl`，状态变更以补丁行追加，重启后自动恢复并去重 |
| 实时推送 | WebSocket `/ws` 广播 `event` / `event.update`，面板无需刷新即可看到状态从「待处理」变「已整理」 |
| 自动整理 | 规则 `tidy-inbox` 启用时，文本文件自动转成带 frontmatter 的 markdown 落到 `data/organized/日期/` |
| 规则开关 | 左侧 9 条内置规则可逐个启停，状态存 `data/rule-state.json`，不修改开源配置 |
| 应用内新建规则 | 规则面板「+ 新建」：起名、勾选触发的文件类型、拖乱码分阈值、选动作（整理为 md / 仅标记通知）、**接入模型**。自定义规则带徽标、可删除，存 `data/custom-rules.json`；内置规则受保护，只能停用不能删 |
| 模型增强 | **每条自动化都能单独配模型**：左侧规则列表每条下方的「模型」下拉，选完即时保存（内置规则也支持，不改动开源 YAML）；整理时由模型生成标题、摘要与标签写入 frontmatter；key 缺失时该事件明确标记失败，不静默降级 |
| 模型档位管理 | 「设置 → 模型档位」里新增/编辑/删除档位、切换默认档、填 API Key（OpenAI 兼容 / Anthropic / Ollama 三种预设）。首次启动自动从 `config/models.yaml` 迁移到 `data/model-profiles.json`；界面只显示 key 脱敏状态，有规则在用的档位禁止删除。key 统一写入本地 `.env`（新档位自动分配环境变量名），与连接器抽屉共用，改一处即生效 |
| 工作区 | 顶部「工作区」按钮进入独立视图：左侧工作区列表（可新建，可绑定仓库地址），右侧详情含归类的自动化规则（动作/模型/状态），规则可加入/移出；删除工作区不影响规则本身 |
| 账户设置 | 设置抽屉「账户」区：上传头像（前端自动裁剪压缩到 128px）、改昵称（顶栏与头像占位同步）、修改密码（验证旧密码） |
| 30 天免登录 | 登录/注册界面勾选「30 天内无需再次登录」：会话记录与服务端 cookie 同步带 30 天有效期（`Max-Age`）；不勾选则为浏览器会话级，关掉窗口即失效 |
| 连接配置入应用 | 连接器抽屉里每个卡片内嵌配置表单：直接在应用里填 Obsidian 路径 / SMTP / Notion / 模型 key 并保存（写入本地 `.env`，secret 只显示脱敏预览），带启用开关，保存后状态即时刷新——不用手动编辑任何文件 |
| 确认队列 | 未命中规则或整理失败的事件待人工确认，可点「整理」手动兜底 |
| 连接健康 | 现场检测核心服务、独立网关、事件落盘通道、连接器在线数，30 秒自动刷新 |

把文件丢进 `inbox/` 就能看到整条链路跑起来。整理只读取原文件、产出写到 `data/organized/`，**绝不删除或移动你的原始文件**。

## Logo 与主题

左上角的文字标识 `RepoPulse` 使用渐变文字：浅色主题下 **Repo 蓝→白、Pulse 白→粉（整体蓝-白-粉）**；切换到深色主题后渐变方向翻转，变为 **粉-白-蓝**。顶部设置按钮可切换浅色 / 深色 / 跟随系统，设置自动保存在本地。独立 Logo 文件见 `assets/logo.svg`（浅色）与 `assets/logo-dark.svg`（深色）。

## 形态

- **独立桌面应用（当前可用）**：`desktop/RepoPulse.vbs` 启动器 —— 自动拉起后端服务，用 Edge/Chrome 应用模式打开**独立窗口（无地址栏、无标签页、可固定任务栏）**，独立 profile 不与日常浏览器共享会话。这是真正的桌面 App 体验，不是网页标签。
- **Tauri v2 原生壳（备选，需补工具链）**：`src-tauri/` 骨架已备，本机 MSVC 缺失暂未编译；补齐后可打包成 `.msi` 原生应用。
- **核心服务**：Node.js 22 + ESM，HTTP API + WebSocket 事件流
- **独立网关**：单独进程，统一接 Webhook、验签、限流、转发，并管理 cloudflared 公网隧道
- **存储**：JSON 文件 + YAML 配置，零数据库服务器

## 目录

```
config/          agents / models / connectors / rules / notify / gateway 配置
src/core/        事件总线、规则引擎、调度器、模型路由
src/gateway/     独立网关进程
src/watchers/    fs / git / github / notion 事件源
src/connectors/  GitHub / Notion / Obsidian / ima / 邮件
src/agents/      organizer / analyzer / summarizer / syncer / notifier / health
src/ui/          原生 HTML/CSS/JS 面板
desktop/         桌面应用启动器、快捷方式安装、停止服务（当前可用方案）
src-tauri/       Tauri 原生桌面壳（备选）
inbox/           投放未整理内容
data/            事件日志、状态、死信、确认队列、整理输出
```

## 启动

### 方式一：桌面应用（推荐）
- **直接双击 `desktop/RepoPulse.exe`** —— 原生 Windows 可执行文件（C# 编译，7.5KB），自动拉起服务 + 打开独立应用窗口
- 或双击 `desktop/安装到桌面.vbs` 建桌面快捷方式（只需一次），以后双击图标启动
- 停止服务：双击 `desktop/停止服务.vbs`

> exe 内含项目绝对路径；移动项目后运行 `node desktop/build-exe.js` 重新生成（用 .NET Framework 自带 C# 编译器，无需额外安装）。

### 连接器
顶部工具栏的「链接」图标打开连接器面板，可查看 GitHub / Notion / Obsidian / 邮件 / ima 的连接状态：
- **GitHub**：自动检测 gh CLI 登录态与当前仓库，显示账号与仓库名
- **Obsidian**：检测 vault 路径、笔记数、写回白名单（Inbox/、Research/）；需在 `.env` 配 `OBSIDIAN_VAULT_PATH` 并在 `config/connectors.yaml` 启用
- **Notion / 邮件 / ima**：显示配置状态与配置说明

### 方式二：命令行
```bash
npm install
npm run dev        # 同时启动核心服务(3000) + 独立网关(8787)
npm run tauri      # Tauri 原生窗口（需先补 MSVC Build Tools）
```

- 面板：`http://127.0.0.1:3000`
- 核心健康检查：`http://127.0.0.1:3000/health` → `{"status":"ok"}`
- 网关健康检查：`http://127.0.0.1:8787/health` → `{"status":"ok","role":"gateway"}`
- 网关状态：`http://127.0.0.1:8787/api/gateway/status`

## 账户与权限

首次打开应用会进入登录页，可登录或注册。注册时需填写**用途问卷**（使用场景必填，用途描述与来源选填）。

- **管理员账号**：`freshpinapple20120518@outlook.com`，初始密码 `Admin@123456`（首次登录后建议修改）。用该邮箱注册的账号会自动成为管理员。
- **管理员面板**：顶部盾牌图标，两个标签——「用户管理」查看所有注册用户及问卷答案，可冻结/解冻任意账户；「反馈管理」查看所有反馈（含反馈人邮箱、类型、时间），可改状态。
- **冻结机制**：被冻结账户登录后会看到醒目提醒，只能提交反馈申诉，无法访问其他功能；管理员能在反馈里看到「冻结时提交」标记。
- **反馈**：所有用户（含冻结用户）可通过顶部反馈图标提交建议/问题/申诉，并在面板查看自己的反馈记录与状态。

> 用户与会话数据：`data/users.json`（含隐私，已 gitignore）、会话存 `%LOCALAPPDATA%\RepoPulse\sessions.json`（用户级目录，避免项目目录被安全软件锁定时导致无法登录）。密码用 scrypt 加盐哈希，不存明文。

## 配置

复制 `.env.example` 为 `.env` 后填入真实凭证，**不要提交 `.env`**。详见 `.env.example` 注释与 `config/*.yaml`。

## 同步到 GitHub（开源）

本项目开源在 https://github.com/05ca2/RepoPulse 。改动后一键同步：

```bash
bash scripts/sync.sh "提交说明"
```

脚本会自动 add、commit、push 到 origin/master。

## 当前进度

- [x] Phase 0 骨架：核心服务、独立网关、Tauri 壳、配置模板、面板空壳
- [ ] Phase 1 事件层
- [ ] Phase 2 规则与整理
- [ ] Phase 2.5 并行调度
- [ ] Phase 3 连接器
- [ ] Phase 4 多模型路由
- [ ] Phase 5 自动化与通知
- [ ] Phase 6 面板完善
- [ ] Phase 7 测试与文档
