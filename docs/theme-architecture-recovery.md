# 主题包与渲染规则

会话漫游机面向 Windows。未选主题、所选配色失效或全部主题包移除时，应用使用内置的 **Fluent WinUI 3 默认蓝**。明暗模式单独保存。

## 安装与选用

- Profile 的 `bundledThemes` 指定首次预装的主题包。省略时预装全部，`[]` 表示零预装。预装包和手动导入的包都可卸载，重启或升级后保留卸载结果。
- 在「设置 → 主题」中导入 ZIP 后，点击主题选用。目录请求失败时保留偏好；确认所选包已移除后清除对应偏好和缓存。

## 编写主题包

新包使用 `schemaVersion: 3`。宿主兼容 v1、v2，在导入时转换旧字段。包的 `version` 独立于应用版本。可参考 [HarmonyOS 7 主题目录](../themes/harmony7) 和 [v2 纸墨样包](../tests/support/neutral-themes/paper-ink)。

| 声明 | 作用 |
|---|---|
| `craft` | 分别选择顶栏布局 `headerChrome`、阅读流布局 `turnLayout` 等外观选项。 |
| `ui.shared`、`ui.light`、`ui.dark` | 设置通用和明暗模式下的样式。工具栏按钮默认继承通用按钮圆角，可用 `--ui-btn-toolbar-radius` 单独覆盖。 |
| `capabilities.loadingIndicator` | `ring` 显示圆环，`morph` 显示形变动画。进度条的轨道、填充和终点标记单独配置。 |
| `capabilities.pointLight` | 开启指针追光。`pointLightTargets` 可指定左轨 `rail`、阅读底栏 `dock` 和顶栏操作按钮 `action`，省略时覆盖三处。 |

宿主按声明渲染，导入时校验[允许的令牌、取值和能力](../shared/theme-ui.ts)。调色算法、组件样式和动效分别配置。

## 验证入口

- [首次预装、导入与卸载](../tests/02-contracts/theme-lifecycle.test.ts)、[首屏与恢复默认](../tests/06-ui/theme-default-runtime.test.ts)
- [按钮与卡片继承](../tests/06-ui/theme-slice-runtime.test.ts)、[弹窗与菜单](../tests/06-ui/theme-dialog-runtime.test.ts)、[顶栏与阅读流](../tests/06-ui/theme-layout-runtime.test.ts)
- [追光范围与清理](../tests/06-ui/theme-optics-runtime.test.ts)、[加载、进度与统计](../tests/06-ui/theme-feedback-runtime.test.ts)
- [宿主中立性](../tests/01-architecture/theme-neutrality-redlines.test.ts)、[主题包边界与默认蓝对照](../tests/02-contracts/theme-pack-boundaries.test.ts)

在隔离用户数据和四个数据源目录的环境中，用 Node 22 依次执行 `node scripts/tasks.mjs check`、`node scripts/tasks.mjs test`、`node scripts/tasks.mjs build --no-prompt`。
