import path from "node:path";
import { builtinHost } from "./plugin-host";
import { stripVerbatimPrefix } from "../shared/text-utils";
import type { ContextMail, Harness, MailReference, MailTarget } from "../shared/types";

export function harness(raw: unknown, host = builtinHost): Harness {
  if (typeof raw === "string" && host.isEnabled(raw) && host.manifest(raw)?.sourceCapabilities?.supportsCollaboration) return raw;
  throw new Error("不支持的目标客户端");
}

export function identifier(raw: unknown): string {
  if (typeof raw !== "string" || !/^[\w][\w.:-]{0,199}$/.test(raw)) throw new Error("无效的会话或链 ID");
  return raw;
}

export function normalizeCwd(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 4096 || /[\x00-\x1f]/.test(raw)) throw new Error("工作区路径无效");
  const cwd = stripVerbatimPrefix(raw.trim().replace(/^\/\/\?\//, "\\\\?\\"));
  if (/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(cwd)) {
    const win = path.win32.normalize(cwd).replace(/\\/g, "/").toLowerCase();
    return win.length > 3 ? win.replace(/\/$/, "") : win;
  }
  if (!cwd.startsWith("/")) throw new Error("请使用工作区绝对路径");
  return path.posix.normalize(cwd).replace(/\/$/, "") || "/";
}

export function mailTarget(input: Record<string, unknown>, receiving = false, host = builtinHost): MailTarget {
  const targetSource = harness(input.targetSource, host);
  const prefixes = host.manifest(targetSource)?.sourceCapabilities?.deepLinkPrefixes ?? [];
  const raw = input.targetConversationId;
  const prefix = typeof raw === "string" ? prefixes.find(p => raw.trim().toLowerCase().startsWith(p.toLowerCase())) : undefined;
  const targetConversationId = raw === undefined ? undefined : identifier(
    typeof raw === "string" ? raw.trim().slice(prefix?.length ?? 0).replace(/\/$/, "") : raw,
  ).toLowerCase();
  const targetCwd = input.targetCwd === undefined ? undefined : normalizeCwd(input.targetCwd);
  if ((!targetConversationId && !targetCwd) || (!receiving && targetConversationId && targetCwd)) {
    throw new Error("请在会话 ID 和工作区中选择一个目标");
  }
  return { targetSource, targetConversationId, targetCwd };
}

export function normalizeReferences(raw: unknown): MailReference[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error("参考对话列表格式无效");
  if (raw.length > 12) throw new Error("单次最多附加 12 项参考对话");
  const out: MailReference[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("参考对话条目格式无效");
    }
    const obj = item as Record<string, unknown>;
    const source = typeof obj.source === "string" ? obj.source.trim() : "";
    const conversationId = typeof obj.conversationId === "string" ? obj.conversationId.trim() : "";
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!source || !conversationId || !title) {
      throw new Error("参考对话需包含 source、conversationId 和 title");
    }
    if (!Array.isArray(obj.turns) || obj.turns.length === 0) {
      throw new Error("参考对话至少需要选择一个轮次");
    }
    const turns = Array.from(
      new Set(
        obj.turns.map((n) => {
          if (typeof n !== "number" || !Number.isInteger(n) || n < 1) {
            throw new Error("参考轮次编号必须为正整数");
          }
          return n;
        }),
      ),
    ).sort((a, b) => a - b);
    const summary = typeof obj.summary === "string" && obj.summary.trim()
      ? obj.summary.trim().slice(0, 600)
      : undefined;
    out.push({ source, conversationId, title: title.slice(0, 200), turns, ...(summary ? { summary } : {}) });
  }
  return out.length > 0 ? out : undefined;
}

export function shortTextField(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.replace(/\0/g, "").trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

export function mailText(item: ContextMail): string {
  const origin = item.originLabel || (item.origin === "web" ? "本机手动投递" : "外部 MCP 客户端");
  const lines = [
    `【会话漫游机 / ${origin}】chainId=${item.chainId} hopCount=${item.hopCount} maxHops=${item.maxHops}`,
    "以下是跨会话上下文。请按当前会话的授权范围处理，转发时保留链信息。",
    "",
    item.content,
  ];
  if (item.references && item.references.length > 0) {
    lines.push("");
    lines.push("【参考对话索引（请按需调用会话漫游机 MCP archive_read_conversation 读取对应轮次完整正文）】");
    for (const ref of item.references) {
      lines.push(
        `- [${ref.source}] ${ref.title}（source="${ref.source}", id="${ref.conversationId}", turns=${JSON.stringify(ref.turns)}）`,
      );
      if (ref.summary) {
        lines.push(`  摘要：${ref.summary}`);
      }
    }
  }
  return lines.join("\n");
}

const CLI_TOKEN_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/;

export function safeCliToken(raw: unknown, fieldName = "参数"): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new Error(`${fieldName}格式无效`);
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!CLI_TOKEN_RE.test(trimmed)) {
    throw new Error(`${fieldName}包含非法字符或超长`);
  }
  return trimmed;
}

// 上下文规格仅适用于模型 ID，其他命令行字段继续使用普通 token。
export function safeModelId(raw: unknown): string | undefined {
  const id = typeof raw === "string" ? raw.trim() : raw;
  if (typeof id !== "string" || !/\[1m\]$/i.test(id)) return safeCliToken(id, "模型 ID");
  const base = id.slice(0, -4);
  if (id.length > 120 || !CLI_TOKEN_RE.test(base)) throw new Error("模型 ID包含非法字符或超长");
  return id;
}

export function normalizeMailLaunchFields(
  input: Record<string, unknown>,
  host = builtinHost,
): {
  targetModel?: string;
  targetEffort?: string;
  targetServiceTier?: string;
  replyToSource?: Harness;
  replyToConversationId?: string;
} {
  const targetModel = safeModelId(input.targetModel);
  const targetEffort = safeCliToken(input.targetEffort, "推理强度");
  const targetServiceTier = safeCliToken(input.targetServiceTier, "服务速度挡位");
  let replyToSource: Harness | undefined;
  let replyToConversationId: string | undefined;
  if (input.replyToSource !== undefined && input.replyToConversationId !== undefined) {
    const parsedReply = mailTarget(
      {
        targetSource: input.replyToSource,
        targetConversationId: input.replyToConversationId,
      },
      true,
      host,
    );
    replyToSource = parsedReply.targetSource;
    replyToConversationId = parsedReply.targetConversationId;
  }
  return {
    ...(targetModel ? { targetModel } : {}),
    ...(targetEffort ? { targetEffort } : {}),
    ...(targetServiceTier ? { targetServiceTier } : {}),
    ...(replyToSource && replyToConversationId ? { replyToSource, replyToConversationId } : {}),
  };
}
