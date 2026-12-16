import type { ContextMail } from "../../shared/types";

export interface PluginNameRef {
  id: string;
  name: string;
}

/**
 * 动态匹配已加载插件列表，将协议握手客户端名（如 `*-mcp-client`、`*-client`）净化为正式显示名。
 */
export function formatPluginClientName(
  rawName: string,
  plugins: ReadonlyArray<PluginNameRef>,
): string {
  const trimmed = rawName.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  const normalized = lower
    .replace(/(?:-mcp)?-client$/i, "")
    .replace(/[-_.\s]+/g, "");
  for (const plugin of plugins) {
    const idLower = plugin.id.toLowerCase();
    const idCompact = idLower.replace(/[-_.\s]+/g, "");
    const nameLower = plugin.name.toLowerCase();
    const nameCompact = nameLower.replace(/[-_.\s]+/g, "");
    if (
      lower === idLower ||
      lower === nameLower ||
      normalized === idCompact ||
      normalized === nameCompact ||
      lower.startsWith(`${idLower}-`) ||
      lower.startsWith(`${idLower}_`) ||
      lower.includes(idLower) ||
      lower.includes(nameLower)
    ) {
      return plugin.name;
    }
  }
  return trimmed;
}

/**
 * 格式化任务来源显示文案，动态清洗历史 `来自 *-mcp-client` 前缀。
 */
export function formatMailOriginLabel(
  item: Pick<ContextMail, "origin" | "originLabel">,
  plugins: ReadonlyArray<PluginNameRef>,
): string {
  const raw = item.originLabel?.trim() || "";
  if (raw) {
    const prefix = "来自 ";
    if (raw.startsWith(prefix)) {
      const clientPart = raw.slice(prefix.length).trim();
      const normalized = formatPluginClientName(clientPart, plugins);
      return normalized ? `${prefix}${normalized}` : raw;
    }
    return formatPluginClientName(raw, plugins);
  }
  return item.origin === "mcp" ? "外部 AI 派发" : "手动追加";
}

/**
 * 解析跨助手任务的目标对话标题：缺省或等于原始会话 UUID 时自动反查本地已加载会话标题。
 */
export function resolveMailTargetTitle(
  item: Pick<ContextMail, "targetSource" | "targetTitle" | "targetConversationId" | "targetCwd">,
  getItems: (sourceId: string) => ReadonlyArray<{ id: string; title: string }>,
): string {
  const convId = item.targetConversationId?.trim() || "";
  const explicit = item.targetTitle?.trim() || "";
  if (explicit && (!convId || explicit.toLowerCase() !== convId.toLowerCase())) {
    return explicit;
  }
  if (convId) {
    const matched = getItems(item.targetSource).find(
      (it) => it.id.toLowerCase() === convId.toLowerCase(),
    );
    if (matched?.title?.trim()) return matched.title.trim();
    return convId;
  }
  return item.targetCwd || item.targetSource;
}
