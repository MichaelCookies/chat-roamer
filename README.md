<p align="left">
  <img src="public/logo.png" width="84" height="84" alt="ChatRoamer CRC Logo" />
</p>

# 会话漫游机 (ChatRoamer)

**ChatRoamer** 是一款面向多源本地 AI 会话的只读记忆库与跨助手漫游协作桌面端，基于 **Vue 3 + TypeScript + Vite**、**Node 22 HTTP / MCP 网关** 与 **Electron 35** 构建，开箱支持 **Google AI Studio**、**Codex（Desktop / CLI）**、**Claude（Desktop / CLI）** 与 **Antigravity（IDE / CLI）** 四类本地数据源。

---

## 核心特色

1. **多源本地会话统一只读漫游**
   - 直接解析本机已有的 AI Studio JSON、Codex SQLite/Rollout JSONL、Claude Code JSONL 与 Antigravity 会话日志，全程本地只读读取、零云端上传。
   - 星标收藏、标签分类与阅读批注独立写入应用数据目录，不篡改或污染原始对话文件。
2. **面向长文与研发对话的阅读体验**
   - 支持 Markdown 与 KaTeX 数学公式排版、代码块语法高亮、思考过程与工具调用详情折叠、提问轮次目录（TOC）定位检索、断点阅读进度恢复，以及 Markdown 导出 / PDF 打印。
3. **跨会话上下文引用与免切窗口双端结对**
   - 可在任意对话中直接抽取其他历史会话的指定轮次，生成结构化参考索引并附带在当前追问中发送。
   - 支持「立即发送并运行」「本轮结束后自动发送」「下次提问时附上」三种发送策略；对支持 CLI 续跑的本地助手支持双对话结对自动往返，配合顶栏「全局协作与任务队列」集中管理待命与重试。
4. **即开即用的本地 MCP 网关与无头 `roamer` CLI**
   - 内置 `chat-roamer` 本地 MCP 服务默认关闭、零数据暴露；开启后收敛提供 `roamer_sources`、`roamer_search`、`roamer_read`、`roamer_ask`、`roamer_task`、`roamer_standby`、`roamer_rename` 七项高层意图工具，并在握手时按当前已启用插件动态注入实时引导说明。
   - 可在顶栏「助手连接」面板按数据源与工具粒度精细授权，一键写入或更新 Codex、Claude、Antigravity 客户端配置（启动期只读巡检，写前校验并在应用数据目录隔离保存备份）。
   - 提供无头 CLI（`roamer`），无需启动 HTTP 服务或桌面窗口即可在终端直接列出、搜索、读取、导出和投递会话上下文。
5. **数据源与导出插件沙箱**
   - 内置数据源与导出格式全部封装为同一套 `manifest.json + main.js + icon.svg` 单包格式，在独立 `Worker + node:vm` 沙箱中执行；第三方插件默认关闭命令行执行与配置改写等高权限，支持本地开发链接与热重载调试。
6. **可独立安装的主题包**
   - 提供 WinUI3、Material You 和 HarmonyOS 7 三套主题，共 15 种配色。可在「设置 → 主题」中导入、选用和卸载。未选主题或所选包已移除时，应用使用 WinUI3 默认蓝。
7. **嵌入式 `defconfig` 风格多配置隔离构建**
   - 所有应用标识、中文显示名、作者信息、仓库地址、`%APPDATA%` 数据目录与安装包前缀均由根目录 [product.json](product.json) 统一控制。
   - 可在 `configs/` 下维护多个本地私有配置（已被 `.gitignore` 忽略），按配置代号输出到相互独立的 `./build/<profile>/` 构建树，既支持与主版共享同一份数据目录，也支持彻底隔离数据、同机双开安装测试。

---

## 从源码拉取、开发与调试

### 环境要求

- **Node.js**：`>= 22.5`（服务端内置 SQLite 与插件 VM 沙箱依赖 Node 22 原生特性）
- **npm**：`>= 10`
- **系统说明**：Web 服务、无头 CLI 与前端开发联调跨平台可用；桌面端 `.exe` 安装包打包（NSIS）面向 Windows x64。

### 拉取源码与安装依赖

以下命令均在**仓库根目录**执行：

```bash
git clone https://github.com/MichaelCookies/chat-roamer.git
cd chat-roamer
npm install
```

如需自定义本地开发时的归档读取目录或端口，可复制 `.env.local.example` 为 `.env.local`（`.env.local` 已被 `.gitignore` 忽略）：

```ini
AISTUDIO_ARCHIVE_DIR=./data/aistudio
# CODEX_HOME=~/.codex
# CLAUDE_HOME=~/.claude
# AGY_DIR=~/.gemini/antigravity
API_PORT=18181
WEB_DEV_PORT=18180
```

### 日常调试与测试

| 场景 | 命令 | 说明 |
| :--- | :--- | :--- |
| **Web 热重载联调** | `npm run dev` | 同时拉起后端接口服务（热更新）与 Vite 前端 HMR；可用 `node scripts/dev.mjs --profile <代号>` 按指定配置调试 |
| **Electron 桌面联调** | `npm run desktop` | 启动原生桌面窗口；支持加 `-- --profile <代号>` 加载并预览指定配置窗口 |
| **本地快速启动** | `npm start` 或 `npm run gui` | 启动 `build/default/dist/` 下的已构建产物；`npm run gui` 会在就绪后自动唤起系统浏览器 |
| **静态类型检查** | `npm run check` | 同时校验前端 `vue-tsc` 与后端/核心 `tsc` |
| **自动化隔离测试** | `npm test` | 自动在系统临时目录隔离运行 `tests/01-architecture` ～ `tests/06-ui` 六层测试套件（五层单向 DAG 门禁、契约与迁移、插件沙箱、服务状态机、协议桥接与 Vue SFC 运行时组件测试），不读写本机真实会话目录 |

---

## 多配置构建、目录说明与清理

所有构建、打包与清理命令均在**仓库根目录**下运行。

### 1. 构建产物落在哪个相对目录？

ChatRoamer 采用与 Linux 内核 `make O=...` 类似的**按配置名隔离构建树**，不同配置的中间编译产物、打包配置文件与最终安装包各自存放在 `./build/<profile>/` 下，互不覆盖：

```text
./                                # 仓库根目录（执行所有命令的工作目录）
├── product.json                  # 默认公开产品配置（对应 profile = default）
├── configs/
│   ├── README.md                 # 配置字段与多配置用法详述
│   └── *.local.json              # 本地私有配置模板（已 gitignore，不随仓库提交）
├── build/                        # 全部构建输出根（已 gitignore）
│   ├── default/                  # 默认配置构建目录
│   │   ├── dist/                 # client/、server/、plugins/、themes/、cli/
│   │   ├── electron-builder.json # 自动生成的打包参数文件
│   │   └── release/              # ChatRoamer-Setup-2.0.0-beta2.exe 与解包目录
│   └── <你的代号>/               # 例如 --profile mybuild 的独立构建树
│       ├── dist/
│       ├── electron-builder.json
│       └── release/              # <Prefix>-Setup-2.0.0-beta2.exe
└── dist/                         # 仅由 build:plugins / npm test 生成的源码态沙箱测试缓存
```

### 2. 怎么控制不同的构建方式？

1. **构建默认发布版（读取根目录 `product.json`）**

   ```bash
   # 仅编译前端静态资源、后端网关、内置插件与 CLI 到 ./build/default/dist/
   npm run build

   # 构建并打包 Windows x64 NSIS 安装包到 ./build/default/release/ChatRoamer-Setup-2.0.0-beta2.exe
   node scripts/tasks.mjs desktop:build --no-prompt
   ```

2. **多配置交互式菜单选型（`menuconfig` 模式）**

   当你在 `configs/` 下放好自己的 `configs/<代号>.local.json` 后（字段说明见 [configs/README.md](configs/README.md)）：

   ```bash
   # 在交互终端直接运行，若检测到 configs/*.local.json 会弹出配置与数据目录选单
   npm run desktop:build

   # 或者随时显式唤出选单
   npm run desktop:select
   ```

   菜单支持一步选定 **Profile 代号** 与 **`%APPDATA%` 用户数据目录策略**：
   - **沿用预设目录**：按该 Profile JSON 中的 `dataFolderName`；
   - **共享主版目录**：共用 `%APPDATA%\ChatRoamer`（共享收藏/批注/插件配置，桌面端互斥单开）；
   - **独立隔离目录**：自动隔离为独立目录名与独立 `appId`，可与正式版同机并存安装、同时打开；
   - **自定义目录名**：手动输入 `%APPDATA%\<自定义目录名>`。

3. **命令行非交互精确控制（适合脚本或批处理）**

   ```bash
   # 指定某个本地配置打包（输出到 ./build/mybuild/）
   node scripts/tasks.mjs desktop:build --profile mybuild --no-prompt

   # 仅编译前后端产物（不生成安装包）
   node scripts/tasks.mjs build --profile mybuild

   # 强制共享主版数据目录 / 强制独立隔离数据目录 / 指定数据目录名
   node scripts/tasks.mjs desktop:build --profile mybuild --share-data --no-prompt
   node scripts/tasks.mjs desktop:build --profile mybuild --isolate-data --no-prompt
   node scripts/tasks.mjs desktop:build --profile mybuild --data-folder ChatRoamer-Lab --no-prompt

   # 像 Linux 内核 O= 一样显式指定输出相对目录（同样支持 --out-dir）
   node scripts/tasks.mjs desktop:build --profile mybuild O=build/release-rc1 --no-prompt
   ```

### 3. 怎么删除不同的构建产物？

无需手工翻找零散产物，可用内置 `clean` 命令精准删除单个构建树，或一键全清：

```bash
# 仅删除默认 default 构建目录（./build/default/），保留其他自定义 Profile 产物
npm run clean

# 仅删除指定 Profile 的构建目录（例如 ./build/mybuild/）
npm run clean -- --profile mybuild

# 删除通过 O= / --out-dir 指定的自定义输出目录
node scripts/tasks.mjs clean O=build/release-rc1

# 清空全部构建产物与测试编译缓存（删除 ./build/、./dist/、./release/）
npm run clean:all
```

也可以直接在文件管理器或终端删除对应的相对目录 `./build/<profile>/`。

---

## 软件使用简介

1. **导入与浏览历史会话**
   - 打开应用后自动探测本机 Codex、Claude、Antigravity 默认目录；如需读取 AI Studio 导出的 JSON 文件或配置多目录档案，可在左侧导航轨底部打开「插件中心」指定本地文件夹。
   - 使用顶部搜索框或 `Ctrl + K` 进行跨源全文检索；对重点会话可加星标、自定义标签与个人批注。
2. **长文阅读与导出**
   - 底部悬浮工具栏提供「轮次」目录过滤定位、「显示」菜单（一键展开/折叠全部思考过程与工具操作）与回到顶部按钮。
   - 阅读页头卡与顶栏按滚动位置接力提供唯一「导出」菜单，支持全量或挑选指定轮次导出 Markdown / 纯文本，或调用系统打印另存为 PDF。
3. **助手连接与跨助手协作**
   - 点击顶栏 **助手连接** 打开连接与权限面板，按需开启本地 MCP 服务、选择允许外部 AI 读取的数据源与 `roamer_*` 工具权限，并对 Antigravity / Claude / Codex 一键连接或热重连。
   - 在本地助手阅读页右下角点击「继续提问」展开提问与协作面板，可直接追问、附加其他历史会话轮次作为参考上下文，或开启原地待命与双对话自动往返结对。
4. **插件中心、数据迁移与终端 CLI**
   - 桌面端默认将应用配置与检索索引存于 `%APPDATA%\ChatRoamer\data`，可在左侧导航轨底部「全局设置 -> 数据与存储」中一键迁移至任意自定义目录。
   - 喜欢纯终端管道工作的用户可直接使用 `roamer` CLI（构建后可执行）：

     ```bash
     npm run roamer -- sources
     npm run roamer -- ls --query "检索词"
     npm run roamer -- read <idOrUri> --turns 1-3 --include-thoughts
     npm run roamer -- search "关键词" --json
     npm run roamer -- export <idOrUri> --format export-markdown --out out.md
     ```

---

## 进阶文档与开源协议

- 多配置字段与本地私有 Profile 定制：[configs/README.md](configs/README.md)
- 单包插件沙箱开发、权限说明与钩子规范：[docs/PLUGIN_GUIDE.md](docs/PLUGIN_GUIDE.md)
- 主题包格式、渲染规则与验证入口：[docs/theme-architecture-recovery.md](docs/theme-architecture-recovery.md)
- 开源协议：[MIT License](LICENSE) © Michael Cookies
