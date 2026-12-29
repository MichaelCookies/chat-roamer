# 打包配置 Profile 说明（defconfig 模式）

根目录的 [product.json](../product.json) 定义公开仓库默认的应用元信息；若开发者需要在本地打定制版本（例如改名、独立或共享 `%APPDATA%` 数据目录），可以在当前目录下新增 `configs/<代号>.local.json`（已被 `.gitignore` 忽略，不会误提交到开源仓库）。

## 字段说明

| 字段 | 说明 |
| --- | --- |
| `appId` | Electron `appId` 与 Windows `AppUserModelId`（决定注册表卸载项与桌面单实例/通知分组，不同 `appId` 可并存安装） |
| `packageName` | 安装包及产物标识用的小写包名（`a-z0-9._-`） |
| `productName` | 应用显示名称，同时注入网页 `<title>`、顶栏、关于弹窗、桌面窗口标题、NSIS 快捷方式与提示语 |
| `englishName` | 英文副标题名称（显示在「关于」弹窗副标题行） |
| `artifactPrefix` | 安装包输出文件前缀，例如 `<artifactPrefix>-Setup-<version>.exe` |
| `dataFolderName` | Windows `%APPDATA%\\<dataFolderName>` 用户数据目录名；共享同目录即可共用收藏与配置，不同目录则完全隔离 |
| `description` | 应用简介与安装包描述 |
| `author` | 作者名（用于打包元数据与「关于」弹窗版权署名） |
| `copyrightYear` | 版权年份字符串（如 `"2026"`） |
| `logo` | 可选；开源品牌图标槽位（仓库内相对路径，支持 `.svg` 或 `.png`，默认 `"public/logo.svg"`），统一驱动主程序左轨、关于页、网页图标、按 Profile 隔离派生的 `.ico` 及 WebView2 安装/卸载器左栏图标槽位 |
| `repositoryUrl` | 可选；开源仓库 `http(s)://` 地址，将在「关于」弹窗中附带 GitHub 图标展示，设为空字符串 `""` 则隐藏 |
| `bundledPlugins` | 插件首次预装清单。省略为全部，`[]` 为零包。每个数据目录只登记一次，卸载不删发行文件，重启或升级不补装。手动导入 `build/<profile>/dist/plugins/<id>/` 按外部插件授权。 |
| `bundledThemes` | 首次预装的主题包 ID。省略为全部，`[]` 为零包；已卸载的包不会随重启或升级补装。构建产物在 `build/<profile>/dist/themes/*.zip`。 |
| `themeRepositoryUrl` | 可选，默认主题 ZIP 直链。没有本地发行 ZIP 时使用；未配置则指向同版本 GitHub Release 附件。 |
| `releaseFeedUrl` | 可选；更新说明 JSON 地址（必须为 `https://`），设为空字符串 `""` 则仅使用内置更新说明 |
| `update` | 可选；自动更新源配置对象（`github` 或 `generic`）；若根 `product.json` 开启了自动更新而某个本地 Profile 不需要带自动更新模块，显式设为 `null` 即可在构建与打包期彻底剥离 |
| `version` | 可选；未填写时自动继承根目录 `package.json` 的 `version` |

`configs/*.local.json` 支持只写需要覆盖的部分字段，其余字段自动回退到根目录 `product.json`。

## 切换方式

- **交互式菜单选型（类似 `menuconfig`）**：
  - 检测到 `configs/` 下存在多个配置且未显式传入 `--profile` 时，运行 `npm run desktop:build` 会在终端提示选择 Profile 与数据目录策略（共享主版目录 / 独立隔离目录 / 自定义目录名）。
  - 随时显式唤出选单：`npm run desktop:select`（或在任意构建命令后加 `-- --select`）。
- **命令行非交互指定（适合脚本或 CI）**：
  - 按代号选择：`node scripts/tasks.mjs desktop:build --profile dev` 或 `ROAMER_PROFILE=dev npm run desktop:build`
  - 自定义输出目录（类似内核 `make O=...`）：`node scripts/tasks.mjs desktop:build --profile dev O=build/dev-lab` 或 `--out-dir build/dev-lab`
  - 强制共享主版数据目录：`node scripts/tasks.mjs desktop:build --profile liaonima --share-data`
  - 强制使用独立隔离目录：`node scripts/tasks.mjs desktop:build --profile liaonima --isolate-data`
  - 直接指定数据目录名：`node scripts/tasks.mjs desktop:build --profile dev --data-folder CustomRoamer`
  - 禁止交互直接按默认（或环境变量）构建：`node scripts/tasks.mjs desktop:build --no-prompt`

## 按 Profile 隔离的构建产物目录（`build/<profile>/`）

每次按不同 Profile 构建都会输出到各自独立目录，互不覆盖：

```text
build/
├── default/       # 默认配置 product.json
│   ├── dist/      # client/、server/、plugins/、cli/
│   ├── electron-builder.json
│   └── release/   # ChatRoamer-Setup-<version>.exe
├── liaonima/      # configs/liaonima.local.json
│   ├── dist/
│   ├── electron-builder.json
│   └── release/   # LiaoNiMa-Setup-<version>.exe
└── dev/           # configs/dev.local.json
    ├── dist/
    ├── electron-builder.json
    └── release/   # ChatRoamer-Dev-Setup-<version>.exe
```

## 清理构建产物

- 删除默认 `default` 构建树（`./build/default/`）：`npm run clean`
- 删除指定 Profile 的构建树：`npm run clean -- --profile <代号>`
- 删除自定义 `O=` 输出目录：`node scripts/tasks.mjs clean O=build/<自定义目录>`
- 清空全部构建树与测试缓存（`build/`、`dist/`、`release/`）：`npm run clean:all`
