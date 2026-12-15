// 仅在编译期提供类型。纯解析函数由 esbuild 内联，VM 中没有宿主模块解析器。
type PluginContext = import("./plugin-toolbox").PluginContext;
declare const parseAiStudioJson: typeof import("../shared/providers/aistudio-parser").parseAiStudioJson;
declare const decodeConversationId: typeof import("../shared/providers/aistudio-parser").decodeConversationId;
declare const toConversationSummary: typeof import("../shared/markdown-export").toConversationSummary;
declare const exportConversationToMarkdown: typeof import("../shared/markdown-export").exportConversationToMarkdown;
