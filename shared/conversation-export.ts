import { stripMarkdownForPreview } from "./mail-display";
import { messageBodyText } from "./text-utils";
import type { ChatMessage, ConversationDetail, ConversationStats } from "./types";

export type ExportRoleScope = "all" | "model" | "user";

export interface SharedExportContentOptions {
  includeThoughts: boolean;
  includeGrounding: boolean;
  includeMetadata: boolean;
}

export interface SelectiveExportFilter {
  turns?: Iterable<number>;
  roleScope?: ExportRoleScope;
}

export interface ExportTurnSummary {
  turnNumber: number;
  userSnippet: string;
  modelSnippet: string;
  hasUser: boolean;
  hasModel: boolean;
  messageCount: number;
}

export function sanitizeExportBasename(rawTitle: string, suffix = ""): string {
  const cleaned = (rawTitle || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .slice(0, 92)
    .trim()
    .replace(/[ .]+$/, "");
  const safeBase = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(cleaned)
    ? `_${cleaned}`
    : cleaned || "conversation";
  return suffix ? `${safeBase}-${suffix}` : safeBase;
}

function summarizeMessageSnippet(msg: ChatMessage, maxLen = 96): string {
  const raw =
    messageBodyText(msg).trim() ||
    msg.questionReplies?.map((q) => `${q.question}: ${q.answer}`).join(" ") ||
    (msg.attachments?.length ? `[附件 ${msg.attachments.length} 个]` : "") ||
    (msg.toolCalls?.length ? `[工具操作 ${msg.toolCalls.length} 步]` : "");
  const flat = stripMarkdownForPreview(raw).replace(/\s+/g, " ").trim();
  if (!flat) return "";
  return flat.length <= maxLen ? flat : `${flat.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * 按轮次聚合对话消息摘要，供「选择指定轮次 / 文本导出」弹窗渲染无复选框描边选态卡片。
 */
export function extractExportTurns(detail: ConversationDetail): ExportTurnSummary[] {
  const byTurn = new Map<
    number,
    {
      userParts: string[];
      modelParts: string[];
      hasUser: boolean;
      hasModel: boolean;
      messageCount: number;
    }
  >();

  for (const msg of detail.messages) {
    const turn = Math.max(1, msg.turnNumber || 1);
    let bucket = byTurn.get(turn);
    if (!bucket) {
      bucket = {
        userParts: [],
        modelParts: [],
        hasUser: false,
        hasModel: false,
        messageCount: 0,
      };
      byTurn.set(turn, bucket);
    }
    bucket.messageCount += 1;
    const snippet = summarizeMessageSnippet(msg);
    if (msg.role === "user") {
      bucket.hasUser = true;
      if (snippet && bucket.userParts.length < 2) bucket.userParts.push(snippet);
    } else {
      bucket.hasModel = true;
      if (snippet && bucket.modelParts.length < 2) bucket.modelParts.push(snippet);
    }
  }

  return Array.from(byTurn.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([turnNumber, bucket]) => ({
      turnNumber,
      userSnippet: bucket.userParts.join(" "),
      modelSnippet: bucket.modelParts.join(" "),
      hasUser: bucket.hasUser,
      hasModel: bucket.hasModel,
      messageCount: bucket.messageCount,
    }));
}

function recomputeStats(
  messages: ChatMessage[],
  fallbackTurnCount: number,
  tokenBreakdownAvailable?: boolean,
): ConversationStats {
  const turnSet = new Set<number>();
  let userMessageCount = 0;
  let modelMessageCount = 0;
  let thoughtCount = 0;
  let groundingCount = 0;
  let attachmentCount = 0;
  let toolCallCount = 0;
  let userTokens = 0;
  let modelTokens = 0;
  let thoughtTokens = 0;
  let charCount = 0;

  for (const msg of messages) {
    turnSet.add(msg.turnNumber);
    charCount += (msg.text || "").length;
    if (msg.role === "user") {
      userMessageCount += 1;
      userTokens += msg.tokenCount || 0;
    } else {
      modelMessageCount += 1;
      modelTokens += msg.tokenCount || 0;
    }
    if (msg.thought) {
      thoughtCount += 1;
      thoughtTokens += msg.thought.tokenCount || 0;
      charCount += (msg.thought.text || "").length;
    }
    if (msg.grounding && (msg.grounding.groundingSources.length > 0 || msg.grounding.webSearchQueries.length > 0)) {
      groundingCount += 1;
    }
    if (msg.attachments?.length) {
      attachmentCount += msg.attachments.length;
    }
    if (msg.toolCalls?.length) {
      toolCallCount += msg.toolCalls.length;
    }
  }

  return {
    turnCount: turnSet.size || fallbackTurnCount,
    userMessageCount,
    modelMessageCount,
    thoughtCount,
    groundingCount,
    attachmentCount,
    toolCallCount,
    totalTokens: userTokens + modelTokens + thoughtTokens,
    userTokens,
    modelTokens,
    thoughtTokens,
    ...(tokenBreakdownAvailable !== undefined ? { tokenBreakdownAvailable } : {}),
    charCount,
  };
}

/**
 * 按选定轮次集合与角色范围（问答全含 / 仅 AI 回复 / 仅提问）裁剪对话详情，
 * 输出结构完整的 `ConversationDetail` 供导出插件（Markdown 等）、PDF 与纯文本统一消费。
 */
export function sliceConversationDetailForExport(
  detail: ConversationDetail,
  filter?: SelectiveExportFilter,
): ConversationDetail {
  const roleScope: ExportRoleScope = filter?.roleScope ?? "all";
  const turnSet = filter?.turns ? new Set(filter.turns) : null;

  const filteredMessages = detail.messages.filter((msg) => {
    if (turnSet && !turnSet.has(msg.turnNumber)) return false;
    if (roleScope === "model" && msg.role !== "model") return false;
    if (roleScope === "user" && msg.role !== "user") return false;
    return true;
  });

  return {
    ...detail,
    messages: filteredMessages,
    stats: recomputeStats(filteredMessages, 0, detail.stats.tokenBreakdownAvailable),
  };
}

/**
 * 将完整或裁剪后的对话格式化为干净易读的纯文本（`.txt` 下载或剪贴板直接粘贴）。
 */
export function exportConversationToPlainText(
  detail: ConversationDetail,
  options: Partial<SharedExportContentOptions> = {},
  extra: { sourceLabel?: string; filenameSuffix?: string } = {},
): { content: string; suggestedFilename: string; mimeType: string } {
  const includeThoughts = options.includeThoughts ?? true;
  const includeGrounding = options.includeGrounding ?? true;
  const includeMetadata = options.includeMetadata ?? true;

  const lines: string[] = [detail.title, "=".repeat(Math.min(48, Math.max(12, detail.title.length * 2))), ""];

  if (includeMetadata) {
    lines.push(`来源：${extra.sourceLabel || detail.source}`);
    if (detail.modelLabel || detail.model) {
      lines.push(`模型：${detail.modelLabel || detail.model}`);
    }
    if (detail.cwd) {
      lines.push(`目录：${detail.cwd}`);
    }
    lines.push(`轮次：${detail.stats.turnCount} 轮`);
    if (detail.stats.totalTokens > 0) {
      lines.push(`Token：${detail.stats.totalTokens.toLocaleString()}`);
    }
    lines.push("");
    if (detail.systemInstruction) {
      lines.push("【系统提示词】", detail.systemInstruction.trim(), "");
    }
  }

  for (const msg of detail.messages) {
    const timeText =
      includeMetadata && msg.createTime
        ? ` (${msg.createTime.slice(0, 16).replace("T", " ")} UTC)`
        : "";
    const roleLabel =
      msg.role === "user"
        ? "提问"
        : includeMetadata && msg.model
          ? `AI 回复 [${msg.model}]`
          : "AI 回复";

    lines.push(`【第 ${msg.turnNumber} 轮 - ${roleLabel}】${timeText}`);

    if (msg.questionReplies?.length) {
      for (const item of msg.questionReplies) {
        lines.push(`- ${item.question}：${item.answer}`);
      }
    }

    if (msg.role === "model" && includeThoughts && msg.thought?.text.trim()) {
      lines.push("[思考过程]", msg.thought.text.trim(), "");
    }

    if (msg.role === "model" && msg.toolCalls?.length) {
      lines.push(`[工具操作 ${msg.toolCalls.length} 步]`);
      for (let i = 0; i < msg.toolCalls.length; i += 1) {
        const step = msg.toolCalls[i];
        const st = step.status ? ` [${step.status}]` : "";
        lines.push(`  ${i + 1}. ${step.kind}: ${step.title}${st}`);
      }
      lines.push("");
    }

    const body = messageBodyText(msg).trim();
    if (body) {
      lines.push(body);
    }

    if (msg.attachments?.length) {
      for (const att of msg.attachments) {
        lines.push(att.url ? `[附件] ${att.label}: ${att.url}` : `[附件] ${att.label}`);
      }
    }

    if (msg.role === "model" && includeGrounding && msg.grounding) {
      if (msg.grounding.webSearchQueries.length > 0) {
        lines.push(`检索词：${msg.grounding.webSearchQueries.join("  ")}`);
      }
      if (msg.grounding.groundingSources.length > 0) {
        lines.push("参考来源：");
        for (const src of msg.grounding.groundingSources) {
          lines.push(`  ${src.referenceNumber}. ${src.title} (${src.uri})`);
        }
      }
    }

    if (msg.errorMessage) {
      lines.push(`[异常] ${msg.errorMessage}`);
    }

    lines.push("");
  }

  return {
    content: `${lines.join("\n").trim()}\n`,
    suggestedFilename: `${sanitizeExportBasename(detail.title, extra.filenameSuffix)}.txt`,
    mimeType: "text/plain;charset=utf-8",
  };
}
