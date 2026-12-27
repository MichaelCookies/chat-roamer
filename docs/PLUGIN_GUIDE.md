# ChatRoamer 插件开发指南

ChatRoamer 对「对话来源」与「导出格式」均采用统一的单包插件规范。内置默认插件与第三方扩展使用同一套打包结构、静态校验与 `node:vm` 沙箱接口。

## 1. 插件目录结构

每个插件包由以下三个文件组成：

```text
my-plugin/
├── manifest.json   # 插件元数据、能力声明与权限申请
├── main.js         # 单文件 ES2022 产物（ESM 或 CJS，无外部 node_modules 依赖）
└── icon.svg        # 正方形矢量图标（禁止脚本、内联事件与外链资源）
```

## 2. 声明规范（`manifest.json`）

- **`kind: "source"`（对话来源）**：声明数据源名称、默认目录提示 `defaultDirHint`、工作台布局 `workbench`、能力开关 `sourceCapabilities`（如 `supportsCollaboration`、`supportsCreateConversation`、`supportsModelSelection`、`supportsConversationRename`、`supportsDeepLink`、`wakeableChannels`）以及所需权限。
- **`kind: "exporter"`（导出格式）**：声明格式名称、输出文件扩展名、可选开关项 `options` 及所需权限。

### 权限模型

| 权限标识 | 作用范围 | 默认策略（第三方插件） |
| :--- | :--- | :--- |
| `read_sessions` | 在配置的对话根目录下只读扫描文件、只读查询 SQLite 并写入本地检索索引 | 安装后激活 |
| `live_status` | 探测会话当前是否处于生成/工具调用状态，并返回增量消息片段 | 安装后激活 |
| `spawn_cli` | 返回唤醒参数由宿主监管执行本地 CLI 续跑 | **默认关闭**（需用户手动开启） |
| `edit_client_config` | 返回目标客户端 MCP/Hook 配置补丁，由宿主事务写入 | **默认关闭**（需用户手动开启） |

> 未开启对应权限开关时，沙箱会自动屏蔽对应 `ctx` API。

## 3. 受控沙箱工具箱（`ctx`）

插件通过全局注册接口导出实例钩子，并在运行时接收宿主注入的 `ctx` 工具箱，不可直接调用 Node 原生文件系统、网络或子进程模块：

- `ctx.fs`：限定在受控根目录内的只读文件访问，自动拦截越界路径与目录逃逸。
- `ctx.sqlite`：只读查询 SQLite 数据库（查询后即时释放文件句柄）。
- `ctx.searchIndex`：读写受控的本地 FTS5 全文索引分片。
- `ctx.cli` / `ctx.configPatcher`：仅在对应高权限开关开启时注入，分别用于可执行探测与事务化配置补丁规划（宿主写入前自动在应用数据目录隔离保存原文件备份）。

### 主要钩子签名

- **`kind: "source"`**：
  - `resolveDefaultDir?(envHints): string`
  - `scanSummaries(ctx): Promise<Array<{ summary, stamp }>>`
  - `readDetail(ctx, id, options?: { live?: boolean }): Promise<ConversationDetail | null>`
  - `resolveDeepLink?(ctx, rawInput): Promise<DeepLinkResolution>`
  - `probeActivity?(ctx, id, summary): Promise<ActivityProbeResult>`
  - `buildWakePlan?(ctx, mail, targetDetail): Promise<WakeCliPlan | null>`
  - `planClientConnect?(ctx, action, options): Promise<ConfigPatchIntent[]>`
  - `planHooks?(ctx, action, options): Promise<ConfigPatchIntent[]>`
- **`kind: "exporter"`**：
  - `exportConversation(ctx, detail, options?: Record<string, boolean>): Promise<{ content, suggestedFilename, mimeType }>`

## 4. 本地调试、安装与热重载

1. **本地开发调试**：将插件目录链接进桌面端「插件中心与存储管理 -> 安装与开发调试」，修改 `main.js` 后点击插件卡片的「重载」即可在不重启主程序的情况下重建沙箱上下文。
2. **静态导入与 GitHub 安装**：支持从本地文件夹导入拷贝，或输入 `owner/repo`、`owner/repo@v1.1.0` 及 GitHub 仓库/Release 链接静态拉取 `manifest.json`、`main.js`、`icon.svg` 三文件（不运行任何第三方 install 脚本）。
3. **命令行管理**：

```bash
npm run roamer -- plugins list
npm run roamer -- plugins install <本地路径或GitHub规格>
npm run roamer -- plugins reload <pluginId>
npm run roamer -- plugins enable <pluginId>
npm run roamer -- plugins remove <pluginId>
```
