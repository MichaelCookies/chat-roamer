<p align="left">
  <img src="public/logo.png" width="84" height="84" alt="ChatRoamer CRC Logo" />
</p>

# 会话漫游机 (ChatRoamer)

本地多源 AI 会话记忆库与跨助手漫游协作桌面端。采用 **Vue 3 + TypeScript + Vite**、**MD3E（Material Design 3 Expressive）**、**Node 22 HTTP/MCP 网关**与 **Electron 35** 构建，原生接入 **Google AI Studio**、**Codex（Desktop / CLI）**、**Claude（Desktop / CLI）** 与 **Antigravity（IDE / CLI）** 四大数据源。

## 核心能力

1. **多源会话只读检索与实时长文阅读**：
   - 本地原会话目录与数据库全程只读解析，零云端上传。
   - 支持全文检索（FTS5 / 增量索引）、思考过程与工具调用步骤折叠、Markdown 数学公式渲染、以及按轮次定位与阅读进度记录。
2. **阅读页跨会话上下文引用与续跑**：
   - 支持从其他会话抽取指定轮次作为结构化参考索引附加到当前会话。
   - 追问面板支持「立即发送并运行」「本轮结束后自动发送」「下次提问时附上」三种分发策略。
3. **免切窗口双端自动结对与全局协作任务队列**：
   - 在当前会话可直接绑定同工程或跨工具伙伴，针对支持 CLI 续跑的 Codex / Claude Code 默认开启免切窗口后台拉起。
   - 顶栏「全局协作与任务队列」集中查看待命接收会话与跨助手任务，支持中断核对、重试与单条停止待命。
4. **受控本地 MCP 网关（`chat-roamer`）与一键配置**：
   - 默认处于安全关闭且零数据源暴露状态；可在顶栏 MCP 控制台开启服务、按数据源及工具粒度授权。
   - 支持 Streamable HTTP（`/mcp`）、HTTP+SSE（`/mcp/sse` + `/mcp/messages`）及 Stdio 桥接，并提供一键写入 Codex、Claude Code、Antigravity 的全球配置（支持硬链接保链写入、事务预检与自动备份）。
5. **纯英文数据目录与自定义存储位置**：
   - 桌面端默认将应用宿主缓存放入 `%APPDATA%\ChatRoamer`，业务数据与配置独立存放在 `%APPDATA%\ChatRoamer\data`。
   - 可在「数据源插件与存储管理」或「关于」中直接打开文件夹、更换自定义保存路径（自动迁移已有收藏、批注、源配置与排队数据并重启生效），或随时恢复默认路径。

## 环境变量与本地配置

复制 `.env.local.example` 为 `.env.local`（`.env.local` 与 `.local/` 已加入 `.gitignore`）：

```ini
AISTUDIO_ARCHIVE_DIR=./data/aistudio
# CODEX_HOME=~/.codex
# CLAUDE_HOME=~/.claude
# AGY_DIR=~/.gemini/antigravity
API_PORT=18181
WEB_DEV_PORT=18180
```

- 个人收藏、自定义标签、阅读批注保存在 `<dataDir>/meta.json`；
- 各插件启停状态与目录路径持久化在 `<dataDir>/sources.json`；
- MCP 服务开关、授权数据源与开放工具持久化在 `<dataDir>/mcp.json`；
- 跨会话排队上下文与待命租约保存在 `<dataDir>/mailbox.json`（默认 24 小时自动清理过期条目）。

## 开发、测试与打包

```bash
npm install           # 安装依赖
npm run dev           # 启动开发模式（API 热重载 + Vite HMR）
npm run check         # TypeScript 类型检查（vue-tsc + tsc）
npm test              # 运行全套隔离单测、弹性和 UI 守卫测试
npm run build         # 构建前端与后端/MCP 服务端产物
npm start             # 启动本地服务（默认 http://127.0.0.1:18180）
npm run desktop       # 启动 Electron 桌面窗口
npm run desktop:build # 构建 Windows NSIS 安装包（build/default/release/ChatRoamer-Setup-1.1.0.exe）
npm run desktop:select # 交互式选择 Profile（configs/*.local.json）与数据目录策略，见 configs/README.md
npm run roamer        # 启动无头核心 CLI（插件管理、源查看、检索与跨会话投递）
npm run mcp           # 启动 Stdio 转发桥（连接运行中的主程序 /mcp）
```

## 扩展插件包（零特权沙箱）

所有数据源与导出格式均封装为 `plugins/<id>/` 下的独立单包插件（`manifest.json` + `index.ts` + `icon.svg`），在 Worker + VM 零特权沙箱中运行，详见 [插件架构与扩展规范](docs/PLUGIN_ARCHITECTURE.md)。

## 协议

[MIT License](LICENSE) © Michael Cookies
