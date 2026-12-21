import type { MailReference, SourcePluginSummary } from "./types";

export interface ResolvedExternalOpenAction {
  url: string;
  label: string;
}

const MAX_EXTERNAL_URI_LENGTH = 5800;

/**
 * 依据插件 Manifest 的 externalOpen 声明解析外部原生应用前台激活链接与按钮文案（宿主零助手 ID 硬编码）。
 */
export function resolveExternalOpenAction(
  plugin: SourcePluginSummary | undefined,
  detail?: { id?: string; sourceUri?: string; clientChannel?: string } | null,
): ResolvedExternalOpenAction | null {
  if (!plugin) return null;
  const spec = plugin.capabilities.externalOpen;
  const channel = detail?.clientChannel;

  if (spec?.allowedChannels && spec.allowedChannels.length > 0 && channel) {
    if (!spec.allowedChannels.includes(channel)) {
      return null;
    }
  }

  const label =
    spec?.actionLabel ||
    plugin.capabilities.externalOpenLabel ||
    `打开 ${plugin.title} 窗口`;

  if (spec?.schemeTemplate) {
    if (spec.schemeTemplate.includes("{id}")) {
      const id = detail?.id?.trim();
      if (!id) return null;
      return {
        url: spec.schemeTemplate.replace(/\{id\}/g, encodeURIComponent(id)),
        label,
      };
    }
    return {
      url: spec.schemeTemplate,
      label,
    };
  }

  if (detail?.sourceUri) {
    return { url: detail.sourceUri, label };
  }

  return null;
}

/**
 * 将附加参考对话拼装进外部窗口预填指令（供目标原生窗口通过 MCP 按需读取完整轮次）。
 */
export function formatExternalPromptWithRefs(
  rawPrompt: string,
  references: MailReference[],
): string {
  const cleanPrompt = rawPrompt.trim();
  if (!references.length) return cleanPrompt;
  const refLines = references.map((ref) => {
    const turnsText = ref.turns.length > 0 ? `第 ${ref.turns.join(",")} 轮` : "全部轮次";
    const summaryPart = ref.summary ? `（摘要：${ref.summary}）` : "";
    return `- [${ref.source}]《${ref.title}》(${turnsText}，ID: ${ref.conversationId})${summaryPart}`;
  });
  return [
    "参考历史对话上下文（可通过 chat-roamer MCP 的 archive_read_conversation 读取对应轮次原文）：",
    ...refLines,
    "",
    cleanPrompt || "请结合上方参考对话展开分析并推进后续步骤。",
  ].join("\n");
}

/**
 * 构建外部协议新建会话 URI（如外部 IDE 预填链接）。
 * 若编码后超过操作系统协议命令行安全上限，返回 truncatedToClipboard=true 由调用方配合剪贴板兜底。
 */
export function buildExternalCreateUrl(
  schemeTemplate: string,
  params: { prompt: string; cwd?: string },
): { url: string; truncatedToClipboard: boolean } {
  const buildWithPrompt = (promptValue: string): string => {
    const search = new URLSearchParams();
    if (params.cwd?.trim()) {
      search.set("workspace", params.cwd.trim());
    }
    if (promptValue) {
      search.set("prompt", promptValue);
    }
    const query = search.toString();
    if (schemeTemplate.includes("{query}")) {
      return query
        ? schemeTemplate.replace("{query}", query)
        : schemeTemplate.replace(/\?\{query\}$/, "").replace("{query}", "");
    }
    const sep = schemeTemplate.includes("?") ? "&" : "?";
    return query ? `${schemeTemplate}${sep}${query}` : schemeTemplate;
  };

  const fullUrl = buildWithPrompt(params.prompt);
  if (fullUrl.length <= MAX_EXTERNAL_URI_LENGTH) {
    return { url: fullUrl, truncatedToClipboard: false };
  }

  const shortPrompt = "指令与参考上下文较长，已自动复制到剪贴板，请直接粘贴（Ctrl+V）发送。";
  return {
    url: buildWithPrompt(shortPrompt),
    truncatedToClipboard: true,
  };
}
