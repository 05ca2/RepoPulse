# RepoPulse Phase 0 交付报告

## 本次完成

按《RepoPulse 制作方案》Phase 0 搭建骨架，并加入用户指定的两项特性：**独立桌面应用程序（Tauri）+ 独立网关进程**。

### 改动文件

| 文件 | 作用 |
| --- | --- |
| `package.json` | 项目清单；依赖精简为可加载的 ws/yaml/chokidar/nodemailer + Tauri CLI |
| `.env.example` / `.gitignore` | 凭证占位与忽略规则（凭证只从 .env 读，不进代码） |
| `src/core/http.js` | **新增**：基于 `node:http` 的极简路由（参数路由、JSON/原始 body、静态托管） |
| `src/server.js` | 核心服务：`/health`、`/api/info`、网关转发入口、静态面板、WebSocket `/ws` |
| `src/gateway/gateway.js` | **独立网关进程**：`/health`、`/api/gateway/status` |
| `scripts/dev.js` | 一条命令并行拉起核心 + 网关 |
| `src/ui/{index.html,app.js,style.css}` | 面板空壳：统计卡、事件流、筛选、确认队列、连接健康、打印样式 |
| `config/*.yaml` | agents/models/connectors/rules/notify + **新增 gateway.yaml**（独立网关+隧道） |
| `src-tauri/*` | Tauri v2 桌面壳骨架 |
| `tests/phase0.test.js` | Phase 0 验收测试（3 项） |
| `README.md` | 启动方式与进度 |

### 关键技术决策

本机 npm 依赖树被 `[safe-delete]` 守卫拦截，express 缺 `accepts`、simple-git 缺子依赖，多次安装均失败。按沙箱经验**改用 Node 内置 `node:http` 自研路由**（`src/core/http.js`），彻底去掉 express/simple-git 依赖，核心与网关零外部依赖即可运行。ws/yaml/chokidar/nodemailer 均可正常加载，予以保留。

### 验收结果（Phase 0）

```
核心 /health            → {"status":"ok"}                    ✓
网关 /health            → {"status":"ok","role":"gateway"}   ✓
网关 /api/gateway/status→ 端口/upstream/路由/隧道状态        ✓
面板静态资源             → 200 text/html + text/javascript   ✓
WebSocket /ws 握手       → {"type":"hello",...}              ✓
npm test                 → 3 pass / 0 fail                   ✓
```

## 已知限制（需用户确认后再推进）

1. **桌面应用已交付（当前可用方案）**：用 Windows 自带的 Edge/Chrome 应用模式做成独立桌面 App —— `desktop/RepoPulse.vbs` 启动器自动拉起服务并打开**无地址栏、无标签、可固定任务栏的独立窗口**，独立 profile 不污染日常浏览器。已实测：Edge App 进程启动、面板 HTTP 200、标题正确。配套 `安装到桌面.vbs`（一键建快捷方式）与 `停止服务.vbs`。
   - 注：Tauri v2 原生壳骨架仍在 `src-tauri/`，但本机 MSVC 的 `cl.exe/link.exe` 缺失、`.cargo/bin` shim 为 0 字节坏硬链接、`cargo check` 拉 crates.io 索引 3 小时未完成，故暂未编译 `.msi`。以后补齐 MSVC + 修 shim 可切换为纯原生壳。当前桌面方案已满足「独立应用程序」诉求。
2. **cloudflared 隧道**：二进制已就绪（v2026.7.3），但需在 Phase 3 接入网关路由并配置 token；当前 `TUNNEL_ENABLED=false`。

## 启动方式

**桌面应用（推荐）**：双击 `desktop/安装到桌面.vbs` 建快捷方式 → 以后双击桌面 `RepoPulse` 图标即可（自动拉服务+开独立窗口）；停止用 `desktop/停止服务.vbs`。

**命令行**：

```bash
cd D:/新建文件夹/RepoPulse
npm run dev     # 核心 3000 + 网关 8787
npm test        # Phase 0 验收
npm run tauri   # Tauri 原生窗口（需先补 MSVC 工具链）
```

## 本轮新增：Logo + 主题设置 + GitHub 开源

### Logo 设计
- `assets/logo.svg`（浅色）与 `assets/logo-dark.svg`（深色）：图标（脉冲波形+仓库节点）+ 文字标识。
- 渐变严格按要求：浅色 **蓝→白→粉**（Repo 蓝白、Pulse 白粉）；深色翻转成 **粉→白→蓝**。
- UI 左上角品牌用 CSS `background-clip:text` 实现同一渐变，`data-theme` 切换时自动翻转；已用 Edge headless 截图验证浅色/深色两种渲染均正确。

### 主题设置
- 设置齿轮按钮 → 抽屉面板，三选项：浅色 / 深色 / 跟随系统。
- `localStorage` 持久化；跟随系统用 `prefers-color-scheme` 实时监听。
- 支持 URL 参数 `?theme=light|dark|system` 临时预览；`?theme=light` 仅覆盖本次加载，不清空持久化设置。

### GitHub 开源
- 仓库：**https://github.com/05ca2/RepoPulse**（公开）
- 已推送 2 个提交（Phase 0 代码 + Logo/主题/文档），工作区干净。
- 后续改动一键同步：`bash scripts/sync.sh "提交说明"`。

## 下一步

按方案进入 **Phase 1 事件层**：fsWatcher 监听 inbox/、eventBus 落盘 events.jsonl、WebSocket 广播、面板事件流。是否继续？
