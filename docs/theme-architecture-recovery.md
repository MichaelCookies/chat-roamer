# 主题渲染：产品约定与验证入口

会话漫游机只承诺适配 Windows。未选择主题、所选配色失效或主题包全部移除时，均使用 **FWUI3 默认蓝**。用户的明暗模式偏好与主题选择独立。

| 约定 | 可执行证据 |
|---|---|
| 默认外观不由目录顺序决定。没有正式蓝色包时，基础渲染不读包文件，也不伪造已安装项。 | [磁盘缺包、完整样式与交互属性对照](../tests/02-contracts/theme-pack-boundaries.test.ts) |
| Profile 只决定首次预装。预装、手动导入共用安装目录，卸载后升级不补装。 | [发行 ZIP、跨版本重启与零包导入](../tests/02-contracts/theme-lifecycle.test.ts) |
| 导入不等于选用。请求失败不抹掉偏好，确认移除后不复用旧快照。 | [首屏、重启、设置页导入与恢复默认、过期请求](../tests/06-ui/theme-default-runtime.test.ts) |
| 名称不决定外观。工具栏按钮默认继承通用圆角；`ui.shared` 中的 `--ui-btn-toolbar-radius` 仅影响工具栏按钮和菜单触发器，不改变菜单内容。 | [按钮、卡片、分段控件的实际计算样式](../tests/06-ui/theme-slice-runtime.test.ts) |
| 业务只声明动作与风险；只有互斥选项才可切换为单选。确认窗口可继承通用弹窗圆角，也可单独覆盖。菜单指示条与勾选标志可独立切换。 | [挂载、回车、取消、混搭和回退](../tests/06-ui/theme-dialog-runtime.test.ts) |

新包使用 `schemaVersion: 2`，包自身的 `version` 与应用版本独立。保留 v1 旧包读取；不支持的新版在覆盖旧包之前拒绝。

[纸墨样包](../tests/support/neutral-themes/paper-ink/style.json) 可用作局部声明示例。宿主只接收[已登记的键与能力](../shared/theme-ui.ts)，不开放任意 CSS。`pointLight` 目前只传递开关，未实现光效。

在工作树根目录用 Node 22 执行 `node scripts/tasks.mjs check`、`node scripts/tasks.mjs test` 和 `node scripts/tasks.mjs build --no-prompt`。测试须隔离用户与四源目录。

全站迁移尚未完成：[专属样式表、宿主风格分支和旧命名](../tests/01-architecture/theme-neutrality-redlines.test.ts) 以及[存量包风格枚举](../tests/02-contracts/theme-pack-boundaries.test.ts) 仍由测试直接报告。
