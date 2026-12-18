// 仅在编译期提供类型；插件辅助函数须通过常规模块显式导入并在构建期由 esbuild 内联。
type PluginContext = import("./plugin-toolbox").PluginContext;
