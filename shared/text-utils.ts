import type { ChatMessage, SourceId, SourcePluginSummary } from "./types";

/** 纯文本视图也要保留划词上下文，避免仅有批注的轮次失去正文。 */
export function messageBodyText(message: ChatMessage): string {
  if (!message.annotations?.length) return message.text;
  const annotations = message.annotations.map(({ target, comment }) =>
    target ? `「${target}」${comment}` : comment,
  );
  return [...annotations, message.text].filter(Boolean).join("\n\n");
}

const DEFAULT_MAX_TEXT_CHARS = 8_000;
const UUID_EXACT_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 剥离 Windows 长路径前缀 `\\?\` 与 `file:///`。
 */
export function stripVerbatimPrefix(rawPath?: string | null): string {
  if (!rawPath) return "";
  let clean = rawPath.trim();
  if (clean.startsWith("file:///")) {
    clean = decodeURIComponent(clean.slice("file:///".length));
  }
  if (clean.startsWith("\\\\?\\UNC\\")) {
    return `\\\\${clean.slice("\\\\?\\UNC\\".length)}`;
  }
  if (clean.startsWith("\\\\?\\")) {
    return clean.slice("\\\\?\\".length);
  }
  return clean;
}

/**
 * 截断过长文本以防巨型命令输出或日志阻塞渲染或上下文响应。
 */
export function truncateText(
  text: string,
  maxChars = DEFAULT_MAX_TEXT_CHARS,
): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n\n…[已截断 ${omitted.toLocaleString()} 个字符]`;
}

export interface DetectedPluginDeepLink {
  sourceId: SourceId;
  input: string;
  extractedId: string;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 基于插件声明的 `deepLinkPrefixes` 与 `acceptsUuidDeepLink` 通用识别深链与裸 ID。
 */
export function detectPluginDeepLink(
  rawInput: string,
  plugins: SourcePluginSummary[],
): DetectedPluginDeepLink | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  for (const plugin of plugins) {
    if (!plugin.enabled || !plugin.capabilities.supportsDeepLink) continue;
    const prefixes = plugin.capabilities.deepLinkPrefixes ?? [];
    for (const prefix of prefixes) {
      if (!prefix) continue;
      const re = new RegExp(
        `${escapeRegExp(prefix)}([A-Za-z0-9._:-]+)`,
        "i",
      );
      const m = trimmed.match(re);
      if (m && m[1]) {
        return {
          sourceId: plugin.id,
          input: trimmed,
          extractedId: m[1].toLowerCase(),
        };
      }
    }
  }

  if (UUID_EXACT_RE.test(trimmed)) {
    for (const plugin of plugins) {
      if (
        plugin.enabled &&
        plugin.capabilities.supportsDeepLink &&
        plugin.capabilities.acceptsUuidDeepLink
      ) {
        return {
          sourceId: plugin.id,
          input: trimmed,
          extractedId: trimmed.toLowerCase(),
        };
      }
    }
  }

  return null;
}
