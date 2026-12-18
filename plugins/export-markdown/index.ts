import { exportConversationToMarkdown } from "../../shared/markdown-export";
import type { ConversationDetail } from "../../shared/types";

export function exportConversation(ctx: PluginContext, detail: ConversationDetail, options: Record<string, boolean> = {}) {
  const spec = ctx.manifest.exporterSpec!;
  const title = detail.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 100).trim().replace(/[ .]+$/, "");
  const basename = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(title) ? `_${title}` : title || "conversation";
  return {
    content: exportConversationToMarkdown(options.includeMetadata === false ? {
      ...detail,
      messages: detail.messages.map(message => ({ ...message, model: undefined, createTime: undefined })),
    } : detail, {
      includeThoughts: options.includeThoughts ?? true,
      includeGrounding: options.includeGrounding,
      includeSettings: options.includeMetadata,
    }),
    suggestedFilename: basename + spec.fileExtension,
    mimeType: spec.mimeType,
  };
}
