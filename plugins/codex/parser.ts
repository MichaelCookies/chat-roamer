import {
  extractThoughtSteps,
  normalizeMeta,
  parseValidIso,
} from "../../shared/markdown-export";
import { isScratchWorkspacePath } from "../../shared/scratch-workspace";
import { stripVerbatimPrefix } from "../../shared/text-utils";
import type {
  ChatMessage,
  ConversationDetail,
  ConversationMeta,
  ConversationStats,
  EnvironmentInfoItem,
  MessageTextSpan,
  QuestionPromptItem,
  QuestionReplyItem,
  ThoughtBlock,
  ToolCallStep,
} from "../../shared/types";
import {
  cleanCodexModelText,
  cleanCodexPreviewText,
  codexUserPreview,
  extractMatchingQuestionPrompts,
} from "../lib/message-cleaner";
import {
  classifyCodexThreadKind,
  extractAgentTextFromContent,
  extractCodexQuestionPromptsFromArgs,
  extractReasoningText,
  extractUserContentAndAttachments,
  extractUuid,
  formatCodexModelLabel,
  hasUserContent,
  parseCodexThreadLink,
  parseItemCompletedToToolStep,
  parseRolloutMetaLine,
  safeJsonParse,
  stringifyCompact,
  truncateCodexText,
  type CodexHistoryBase,
  type CodexRolloutMeta,
  type CodexSegmentInput,
  type CodexThreadSummarySeed,
} from "./parser-helpers";
export {
  classifyCodexThreadKind,
  extractUuid,
  formatCodexModelLabel,
  parseCodexThreadLink,
  parseRolloutMetaLine,
  stripVerbatimPrefix,
  truncateCodexText,
  type CodexHistoryBase,
  type CodexRolloutMeta,
  type CodexSegmentInput,
  type CodexThreadSummarySeed,
};

type AnswerPart = { text: string; phase?: MessageTextSpan["phase"] };

function answerPhase(value: unknown): MessageTextSpan["phase"] {
  switch (value) {
    case "commentary": return "progress";
    case "partial_answer": return "partial";
    case "final_answer": return "final";
  }
}

// 仍然只存一份正文。阶段定位使用清洗后的偏移，旧记录没有阶段时保持原有整段清洗行为。
function composeAnswer(parts: AnswerPart[]): Pick<ChatMessage, "text" | "textSpans"> {
  if (!parts.some(p => p.phase)) {
    return { text: cleanCodexModelText(parts.map(p => p.text).join("\n\n")) };
  }
  let text = "";
  const textSpans: MessageTextSpan[] = [];
  for (const part of parts) {
    const body = cleanCodexModelText(part.text);
    if (!body) continue;
    if (text) text += "\n\n";
    const start = text.length;
    text += body;
    textSpans.push({ start, end: text.length, phase: part.phase });
  }
  return { text, textSpans };
}

// 选项被提取成独立问答后，不能继续使用提取前的正文偏移。
function takeQuestions(message: ChatMessage, replies: QuestionReplyItem[]) {
  const parts = message.textSpans?.map(({ start, end, phase }) => ({
    text: message.text.slice(start, end), phase,
  })) ?? [{ text: message.text }];
  const prompts: QuestionPromptItem[] = [];
  for (const part of parts) {
    const result = extractMatchingQuestionPrompts(part.text, replies);
    if (!result.prompts.length) continue;
    prompts.push(...result.prompts);
    part.text = result.text;
  }
  if (prompts.length) Object.assign(message, composeAnswer(parts));
  return prompts;
}

// 一次接手可能改变日志格式。按真实轮次预扫，旧日志缺少开始事件时仍按段处理。
function* readTurnEvents(segment: CodexSegmentInput) {
  const create = () => ({
    events: [] as Record<string, unknown>[],
    hasCompletedUser: false,
    hasCompletedAnswer: false,
    inlineImages: [] as string[][],
    userCursor: 0,
  });
  function* emit(batch: ReturnType<typeof create>) {
    // 只在同轮内回填原始事件的内联图片，遇到新一轮即可释放旧事件。
    if (batch.hasCompletedUser) {
      for (const obj of batch.events) {
        if (obj.type !== "response_item" || !obj.payload || typeof obj.payload !== "object") continue;
        const pl = obj.payload as Record<string, unknown>;
        if (pl.type !== "message" || pl.role !== "user") continue;
        const user = extractUserContentAndAttachments(pl.content);
        if (!hasUserContent(user)) continue;
        batch.inlineImages.push(user.attachments.flatMap(a => a.kind === "image" && a.dataUrl ? [a.dataUrl] : []));
      }
    }
    for (const obj of batch.events) yield { obj, batch };
  }

  let batch = create();
  for (const line of segment.lines) {
    const obj = safeJsonParse(line);
    if (!obj) continue;
    if (typeof segment.endOrdinalExclusive === "number" && typeof obj.ordinal === "number" &&
        obj.ordinal >= segment.endOrdinalExclusive) continue;
    if (obj.type === "event_msg" && obj.payload && typeof obj.payload === "object") {
      const pl = obj.payload as Record<string, unknown>;
      if (pl.type === "task_started" || pl.type === "turn_started") {
        yield* emit(batch);
        batch = create();
      }
      if (pl.type === "item_completed" && pl.item && typeof pl.item === "object") {
        const kind = (pl.item as Record<string, unknown>).type;
        if (kind === "UserMessage") batch.hasCompletedUser = true;
        if (kind === "AgentMessage") batch.hasCompletedAnswer = true;
      }
    }
    batch.events.push(obj);
  }
  yield* emit(batch);
}

interface PendingTurnState {
  turnNumber: number;
  startedAt?: string;
  model?: string;
  reasoningEffort?: string;
  thoughtTexts: string[];
  toolCalls: ToolCallStep[];
  answerParts: AnswerPart[];
  finishReason?: "completed" | "aborted";
  questionPrompts: QuestionPromptItem[];
  errorMessage?: string;
  lastTokenCount?: number;
  thoughtTokens?: number;
}

/**
 * 将按历史主线顺序整理好且完成分支截断的 Codex 分段事件解析为通用 `ConversationDetail`。
 */
export function parseCodexRolloutEvents(
  segments: CodexSegmentInput[],
  seed: CodexThreadSummarySeed,
  userMeta?: Partial<ConversationMeta> | null,
): ConversationDetail {
  const messages: ChatMessage[] = [];
  const baseInstructionParts: string[] = [];

  let currentModel = seed.model || "";
  let currentEffort = seed.reasoningEffort || "";
  let currentServiceTier = "";
  let latestCwd = seed.cwd || "";
  let gitBranch = seed.gitBranch;
  let threadSourceObj = seed.source;
  let threadSourceStr = seed.threadSource ?? undefined;
  // 创建时的协议元数据，不是当前写入者，也不决定当前可用的通道或权限。
  const rawMeta: Record<string, string> = {};

  let startedAt = seed.startedAt;
  let endedAt = seed.updatedAt;
  let totalSizeBytes = seed.sizeBytes ?? 0;

  let accUserTokens = 0;
  let accModelTokens = 0;
  let accThoughtTokens = 0;
  let accTotalTokens = 0;
  let prevSegEndTotal = 0;

  let turnNumber = 0;
  let pending: PendingTurnState | null = null;

  const flushPendingModel = () => {
    if (!pending) return;
    const thoughtText = pending.thoughtTexts.join("\n\n").trim();
    const answer = composeAnswer(pending.answerParts);
    if (
      !thoughtText &&
      pending.toolCalls.length === 0 &&
      pending.questionPrompts.length === 0 &&
      !answer.text &&
      !pending.errorMessage
    ) {
      pending = null;
      return;
    }

    const thoughtBlock: ThoughtBlock | undefined = thoughtText
      ? {
          text: thoughtText,
          tokenCount: pending.thoughtTokens ?? 0,
          createTime: pending.startedAt,
          steps: extractThoughtSteps(thoughtText),
        }
      : undefined;

    messages.push({
      id: `msg-${messages.length + 1}`,
      turnNumber: pending.turnNumber,
      role: "model",
      ...answer,
      ...(pending.finishReason ? { finishReason: pending.finishReason } : {}),
      tokenCount: pending.lastTokenCount,
      createTime: pending.startedAt,
      model: pending.model,
      reasoningEffort: pending.reasoningEffort,
      thought: thoughtBlock,
      toolCalls: pending.toolCalls.length > 0 ? pending.toolCalls : undefined,
      questionPrompts:
        pending.questionPrompts.length > 0 ? pending.questionPrompts : undefined,
      errorMessage: pending.errorMessage,
    });
    pending = null;
  };

  const newTurn = (startedAt?: string): PendingTurnState => ({
    turnNumber,
    startedAt,
    model: currentModel || undefined,
    reasoningEffort: currentEffort || undefined,
    thoughtTexts: [],
    toolCalls: [],
    answerParts: [],
    questionPrompts: [],
  });

  const startUserTurn = (user: ReturnType<typeof extractUserContentAndAttachments>, ts?: string) => {
    flushPendingModel();
    turnNumber += 1;
    const { text, attachments, questionReplies, annotations } = user;
    messages.push({
      id: `msg-${messages.length + 1}`,
      turnNumber,
      role: "user",
      text,
      createTime: ts,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(questionReplies.length > 0 ? { questionReplies } : {}),
      ...(annotations.length > 0 ? { annotations } : {}),
    });
    return newTurn(ts);
  };

  const ensurePendingTurn = (timestamp?: string): PendingTurnState => {
    if (turnNumber === 0) turnNumber = 1;
    pending ??= newTurn(timestamp);
    if (!pending.startedAt && timestamp) pending.startedAt = timestamp;
    if (!pending.model && currentModel) pending.model = currentModel;
    if (!pending.reasoningEffort && currentEffort) {
      pending.reasoningEffort = currentEffort;
    }
    return pending;
  };

  const appendAnswer = (item: Record<string, unknown>, ts?: string) => {
    const text = extractAgentTextFromContent(item.content).trim();
    if (text) ensurePendingTurn(ts).answerParts.push({ text, phase: answerPhase(item.phase) });
  };

  let latestThreadName = "";
  for (const segment of segments) {
    if (typeof segment.sizeBytes === "number" && !seed.sizeBytes) {
      totalSizeBytes += segment.sizeBytes;
    }

    const pendingResponseCalls = new Map<string, ToolCallStep>();

    let segFirstTotal: number | undefined;
    let segFirstStepTotal = 0;
    let segPeakTotal = 0;
    let segUserTokens = 0;
    let segModelTokens = 0;
    let segThoughtTokens = 0;

    for (const { obj, batch } of readTurnEvents(segment)) {
      const { hasCompletedUser, hasCompletedAnswer } = batch;
      const evType = typeof obj.type === "string" ? obj.type : "";
      const ts = parseValidIso(obj.timestamp);
      if (ts) {
        if (!startedAt || ts < startedAt) startedAt = ts;
        if (!endedAt || ts > endedAt) endedAt = ts;
      }

      if (evType === "session_meta") {
        const pl =
          obj.payload && typeof obj.payload === "object"
            ? (obj.payload as Record<string, unknown>)
            : null;
        if (pl) {
          if (typeof pl.cwd === "string" && pl.cwd.trim()) {
            latestCwd = stripVerbatimPrefix(pl.cwd);
          }
          if (typeof pl.originator === "string" && pl.originator) rawMeta.originator ??= pl.originator;
          if (typeof pl.cli_version === "string" && pl.cli_version) rawMeta.cliVersion ??= pl.cli_version;
          if (!threadSourceObj && pl.source !== undefined) {
            threadSourceObj = pl.source;
          }
          if (!threadSourceStr && typeof pl.thread_source === "string") {
            threadSourceStr = pl.thread_source;
          }
          const bi =
            pl.base_instructions && typeof pl.base_instructions === "object"
              ? (pl.base_instructions as Record<string, unknown>).text
              : undefined;
          if (
            typeof bi === "string" &&
            bi.trim() &&
            baseInstructionParts.length === 0
          ) {
            baseInstructionParts.push(bi.trim());
          }
          if (!gitBranch && pl.git && typeof pl.git === "object") {
            const b = (pl.git as Record<string, unknown>).branch;
            if (typeof b === "string" && b.trim()) gitBranch = b.trim();
          }
        }
        continue;
      }

      if (evType === "turn_context") {
        const pl =
          obj.payload && typeof obj.payload === "object"
            ? (obj.payload as Record<string, unknown>)
            : null;
        if (pl) {
          if (typeof pl.cwd === "string" && pl.cwd.trim()) {
            latestCwd = stripVerbatimPrefix(pl.cwd);
          }
          const cm =
            pl.collaboration_mode && typeof pl.collaboration_mode === "object"
              ? (pl.collaboration_mode as Record<string, unknown>)
              : undefined;
          const settings =
            cm?.settings && typeof cm.settings === "object"
              ? (cm.settings as Record<string, unknown>)
              : undefined;
          const modelVal =
            typeof pl.model === "string"
              ? pl.model
              : typeof settings?.model === "string"
                ? settings.model
                : undefined;
          const effortVal =
            typeof pl.reasoning_effort === "string"
              ? pl.reasoning_effort
              : typeof settings?.reasoning_effort === "string"
                ? settings.reasoning_effort
                : undefined;
          const tierVal =
            typeof pl.service_tier === "string"
              ? pl.service_tier.trim()
              : typeof settings?.service_tier === "string"
                ? settings.service_tier.trim()
                : undefined;
          if (modelVal) currentModel = modelVal;
          if (effortVal) currentEffort = effortVal;
          if (tierVal) currentServiceTier = tierVal;
          if (pending) {
            if (modelVal) pending.model = modelVal;
            if (effortVal) pending.reasoningEffort = effortVal;
          }
        }
        continue;
      }

      if (evType === "event_msg") {
        const pl =
          obj.payload && typeof obj.payload === "object"
            ? (obj.payload as Record<string, unknown>)
            : null;
        if (!pl) continue;
        const msgType = typeof pl.type === "string" ? pl.type : "";

        if (
          msgType === "token_count" &&
          pl.info &&
          typeof pl.info === "object"
        ) {
          const info = pl.info as Record<string, unknown>;
          const totalUsage =
            info.total_token_usage && typeof info.total_token_usage === "object"
              ? (info.total_token_usage as Record<string, unknown>)
              : undefined;
          const lastUsage =
            info.last_token_usage && typeof info.last_token_usage === "object"
              ? (info.last_token_usage as Record<string, unknown>)
              : undefined;
          if (totalUsage && typeof totalUsage.total_tokens === "number") {
            const totalTok = totalUsage.total_tokens;
            const lastStepTok =
              lastUsage && typeof lastUsage.total_tokens === "number"
                ? lastUsage.total_tokens
                : 0;
            if (segFirstTotal === undefined) {
              segFirstTotal = totalTok;
              segFirstStepTotal = lastStepTok;
            }
            if (totalTok >= segPeakTotal) {
              const inTok =
                typeof totalUsage.input_tokens === "number"
                  ? totalUsage.input_tokens
                  : 0;
              const outTok =
                typeof totalUsage.output_tokens === "number"
                  ? totalUsage.output_tokens
                  : 0;
              const reasonTok =
                typeof totalUsage.reasoning_output_tokens === "number"
                  ? totalUsage.reasoning_output_tokens
                  : 0;
              segPeakTotal = totalTok;
              segUserTokens = inTok;
              segThoughtTokens = reasonTok;
              segModelTokens = Math.max(0, outTok - reasonTok);
            }
          }
          if (lastUsage && pending) {
            const outTok =
              typeof lastUsage.output_tokens === "number"
                ? lastUsage.output_tokens
                : undefined;
            const reasonTok =
              typeof lastUsage.reasoning_output_tokens === "number"
                ? lastUsage.reasoning_output_tokens
                : undefined;
            if (outTok !== undefined) {
              pending.lastTokenCount = (pending.lastTokenCount ?? 0) + outTok;
            }
            if (reasonTok !== undefined) {
              pending.thoughtTokens = (pending.thoughtTokens ?? 0) + reasonTok;
            }
          }
          continue;
        }

        if (msgType === "thread_name_updated") {
          const nextName =
            typeof pl.thread_name === "string" && pl.thread_name.trim()
              ? pl.thread_name.trim()
              : typeof pl.name === "string" && pl.name.trim()
                ? pl.name.trim()
                : "";
          if (nextName) latestThreadName = nextName;
          continue;
        }

        if (msgType === "task_started" || msgType === "turn_started") {
          if (pending?.finishReason) flushPendingModel();
          continue;
        }
        // 首条最终文本可能早于轮次结算；两者都不能用来推断写入权已释放。
        if (msgType === "task_complete" || msgType === "turn_complete") {
          if (pending) pending.finishReason ??= "completed";
          continue;
        }
        if (msgType === "turn_aborted") {
          const turnState = ensurePendingTurn(ts);
          turnState.finishReason = "aborted";
          turnState.errorMessage =
            typeof pl.reason === "string" && pl.reason.trim()
              ? `本轮已中止 (${pl.reason.trim()})`
              : "本轮执行已中止";
          continue;
        }

        if (
          (hasCompletedUser || hasCompletedAnswer) &&
          msgType === "item_completed" &&
          pl.item &&
          typeof pl.item === "object"
        ) {
          const item = pl.item as Record<string, unknown>;
          const itemType = typeof item.type === "string" ? item.type : "";

          if (itemType === "UserMessage") {
            const user = extractUserContentAndAttachments(item.content);
            if (!hasUserContent(user)) continue;
            const { attachments } = user;
            const respDataUrls = batch.inlineImages[batch.userCursor++] ?? [];
            const imgAttachments = attachments.filter(
              (att) => att.kind === "image" && !att.dataUrl,
            );
            if (
              respDataUrls.length > 0 &&
              imgAttachments.length === respDataUrls.length
            ) {
              for (let idx = 0; idx < imgAttachments.length; idx += 1) {
                imgAttachments[idx].dataUrl = respDataUrls[idx];
              }
            }
            pending = startUserTurn(user, ts);
            continue;
          }

          if (itemType === "Reasoning") {
            const rText = extractReasoningText(item);
            if (rText) {
              ensurePendingTurn(ts).thoughtTexts.push(rText);
            }
            continue;
          }

          if (itemType === "AgentMessage") {
            appendAnswer(item, ts);
            continue;
          }

          const step = parseItemCompletedToToolStep(
            item,
            `tool-${messages.length}-${pending?.toolCalls.length ?? 0}`,
          );
          if (step) {
            ensurePendingTurn(ts).toolCalls.push(step);
          }
        }
        continue;
      }

      if (evType === "response_item") {
        const pl =
          obj.payload && typeof obj.payload === "object"
            ? (obj.payload as Record<string, unknown>)
            : null;
        if (!pl) continue;
        const rType = typeof pl.type === "string" ? pl.type : "";
        const role = typeof pl.role === "string" ? pl.role : "";

        if (
          rType === "function_call" &&
          (pl.name === "request_user_input_async" || pl.name === "request_user_input")
        ) {
          const extractedPrompts = extractCodexQuestionPromptsFromArgs(
            pl.arguments ?? pl.input,
          );
          if (extractedPrompts.length > 0) {
            const turnState = ensurePendingTurn(ts);
            const existingKeys = new Set<string>();
            for (const q of turnState.questionPrompts) {
              existingKeys.add(q.question);
              if (q.header) existingKeys.add(q.header);
            }
            for (const qp of extractedPrompts) {
              if (
                !existingKeys.has(qp.question) &&
                (!qp.header || !existingKeys.has(qp.header))
              ) {
                turnState.questionPrompts.push(qp);
                existingKeys.add(qp.question);
                if (qp.header) existingKeys.add(qp.header);
              }
            }
          }
        }

        // 两种归档格式可能只在用户侧或回复侧重复，分别择优，不能因出现了 UserMessage 就丢掉全部回答。
        if (rType === "message" && role === "user") {
          if (!hasCompletedUser) {
            const user = extractUserContentAndAttachments(pl.content);
            if (hasUserContent(user)) pending = startUserTurn(user, ts);
          }
          continue;
        }
        if (rType === "message" && role === "assistant") {
          if (!hasCompletedAnswer) appendAnswer(pl, ts);
          continue;
        }
        if (hasCompletedUser || hasCompletedAnswer) continue;

        if (rType === "reasoning") {
          const rText = extractReasoningText(pl);
          if (rText) ensurePendingTurn(ts).thoughtTexts.push(rText);
          continue;
        }

        if (
          rType === "function_call" ||
          rType === "custom_tool_call" ||
          rType === "local_shell_call"
        ) {
          const callId =
            typeof pl.call_id === "string"
              ? pl.call_id
              : `call-${pending?.toolCalls.length ?? 0}`;
          const name = typeof pl.name === "string" ? pl.name : rType;
          const step: ToolCallStep = {
            id: callId,
            kind:
              name === "exec" || rType === "local_shell_call"
                ? "command"
                : "other",
            title: name,
            input: stringifyCompact(pl.input ?? pl.arguments),
          };
          pendingResponseCalls.set(callId, step);
          ensurePendingTurn(ts).toolCalls.push(step);
          continue;
        }

        if (
          rType === "function_call_output" ||
          rType === "custom_tool_call_output"
        ) {
          const callId = typeof pl.call_id === "string" ? pl.call_id : "";
          const step = pendingResponseCalls.get(callId);
          if (step) {
            step.output = stringifyCompact(pl.output);
          }
        }
      }
    }

    if (segPeakTotal > 0) {
      const continuedPrevCounter =
        prevSegEndTotal > 0 &&
        segFirstTotal !== undefined &&
        segFirstTotal > prevSegEndTotal &&
        segFirstTotal - segFirstStepTotal >= prevSegEndTotal * 0.8;

      if (continuedPrevCounter) {
        accTotalTokens = Math.max(accTotalTokens, segPeakTotal);
        accUserTokens = Math.max(accUserTokens, segUserTokens);
        accModelTokens = Math.max(accModelTokens, segModelTokens);
        accThoughtTokens = Math.max(accThoughtTokens, segThoughtTokens);
      } else {
        accTotalTokens += segPeakTotal;
        accUserTokens += segUserTokens;
        accModelTokens += segModelTokens;
        accThoughtTokens += segThoughtTokens;
      }
      prevSegEndTotal = segPeakTotal;
    }
  }

  flushPendingModel();

  for (let i = 1; i < messages.length; i += 1) {
    const userMsg = messages[i];
    const prevMsg = messages[i - 1];
    if (
      userMsg.role === "user" &&
      userMsg.questionReplies?.length &&
      prevMsg.role === "model"
    ) {
      const existingPrompts = prevMsg.questionPrompts ?? [];
      const unmatchedReplies = [];
      for (const reply of userMsg.questionReplies) {
        const replyQ = reply.question.trim();
        const replyA = reply.answer.trim();
        const matched = existingPrompts.find(
          (p) =>
            p.question.trim() === replyQ ||
            Boolean(p.header && p.header.trim() === replyQ) ||
            (!p.selectedAnswer &&
              replyA.length > 0 &&
              p.options.some((opt) => opt.trim() === replyA)),
        );
        if (matched) {
          if (!matched.selectedAnswer) {
            matched.selectedAnswer = reply.answer;
          }
          if (!matched.header && replyQ && replyQ !== matched.question.trim()) {
            matched.header = replyQ;
          }
        } else {
          unmatchedReplies.push(reply);
        }
      }
      if (unmatchedReplies.length > 0 && prevMsg.text) {
        const extracted = takeQuestions(prevMsg, unmatchedReplies);
        if (extracted.length) prevMsg.questionPrompts = [...existingPrompts, ...extracted];
      }
    }
  }

  for (const msg of messages) {
    if (msg.role === "model" && msg.questionPrompts?.length && msg.text) {
      const stripTargets = msg.questionPrompts.flatMap((p) => {
        const items = [{ question: p.question, answer: p.selectedAnswer ?? "" }];
        if (p.header && p.header !== p.question) {
          items.push({ question: p.header, answer: p.selectedAnswer ?? "" });
        }
        return items;
      });
      takeQuestions(msg, stripTargets);
    }
  }

  const modelMsgs = messages.filter((m) => m.role === "model");
  const userMsgs = messages.filter((m) => m.role === "user");
  const thoughtCount = modelMsgs.filter((m) => Boolean(m.thought)).length;
  const attachmentCount = messages.reduce(
    (acc, m) => acc + (m.attachments?.length ?? 0),
    0,
  );
  const toolCallCount = modelMsgs.reduce(
    (acc, m) => acc + (m.toolCalls?.length ?? 0),
    0,
  );
  const charCount = messages.reduce((acc, m) => acc + m.text.length, 0);

  let totalUserTokens = accUserTokens;
  let totalModelTokens = accModelTokens;
  let totalThoughtTokens = accThoughtTokens;
  const rawTotalTokens = Math.max(
    seed.tokensUsed ?? 0,
    accTotalTokens,
    totalUserTokens + totalModelTokens + totalThoughtTokens,
  );

  if (totalUserTokens === 0 && totalModelTokens === 0 && rawTotalTokens > 0) {
    totalModelTokens = rawTotalTokens;
  }

  const tokenBreakdownAvailable =
    accUserTokens > 0 || accThoughtTokens > 0 || accTotalTokens > 0;

  const stats: ConversationStats = {
    turnCount: Math.max(turnNumber, userMsgs.length),
    userMessageCount: userMsgs.length,
    modelMessageCount: modelMsgs.length,
    thoughtCount,
    groundingCount: 0,
    attachmentCount,
    toolCallCount,
    userTokens: totalUserTokens,
    modelTokens: totalModelTokens,
    thoughtTokens: totalThoughtTokens,
    totalTokens: rawTotalTokens,
    tokenBreakdownAvailable,
    charCount,
  };

  const firstUserMsg = userMsgs.find((m) => m.text.trim() || m.annotations?.length || m.questionReplies?.length);
  const firstUserText = firstUserMsg ? codexUserPreview(firstUserMsg) : "";
  const cleanedSeedPreview = seed.preview
    ? cleanCodexPreviewText(seed.preview)
    : "";
  const previewFlat = (cleanedSeedPreview || firstUserText)
    .replace(/\s+/g, " ")
    .trim();
  const preview =
    previewFlat.length <= 150 ? previewFlat : `${previewFlat.slice(0, 148)}…`;

  const resolvedTitle =
    (seed.title && seed.title.trim()) ||
    latestThreadName ||
    previewFlat.slice(0, 64) ||
    `Codex Thread ${seed.id.slice(0, 8)}`;

  const systemInstruction = baseInstructionParts.join("\n\n");
  const classified = classifyCodexThreadKind(threadSourceObj, threadSourceStr);
  if (typeof threadSourceObj === "string" && /^(cli|vscode|exec|appServer|app_server|unknown)$/.test(threadSourceObj)) {
    rawMeta.sessionSource = threadSourceObj;
  }
  if (threadSourceStr) rawMeta.threadSource = threadSourceStr;
  const modelLabel = formatCodexModelLabel(currentModel, currentEffort);
  const segmentCount = seed.segmentCount ?? segments.length;
  const sourceUri = `codex://threads/${seed.id}`;

  const environmentInfo: EnvironmentInfoItem[] = [
    {
      label: "工作区路径 (cwd)",
      value: latestCwd || "-",
      mono: true,
    },
    {
      label: "模型与推理强度",
      value: modelLabel,
      mono: true,
    },
    {
      label: "Git 分支 / 分段数",
      value: `${gitBranch || "-"}  ${segmentCount} 段`,
      mono: true,
    },
    {
      label: "深度链接",
      value: sourceUri,
      mono: true,
      href: sourceUri,
    },
  ];

  return {
    id: seed.id,
    source: "codex",
    filename: `${seed.id}.jsonl`,
    title: resolvedTitle,
    model: currentModel.trim(),
    modelLabel,
    ...((currentEffort || seed.reasoningEffort)
      ? { reasoningEffort: (currentEffort || seed.reasoningEffort)!.trim() }
      : {}),
    ...(currentServiceTier ? { serviceTier: currentServiceTier } : {}),
    sizeBytes: totalSizeBytes,
    updatedAt: endedAt || new Date().toISOString(),
    startedAt,
    endedAt,
    preview,
    hasSystemInstruction: systemInstruction.length > 0,
    searchEnabled: false,
    sourceUri,
    cwd: latestCwd || undefined,
    ...(seed.isScratchWorkspace || isScratchWorkspacePath(latestCwd)
      ? { isScratchWorkspace: true }
      : {}),
    gitBranch,
    archived: Boolean(seed.archived),
    threadKind: classified.kind,
    threadKindLabel:
      classified.kind === "guardian"
        ? "Guardian 审查"
        : classified.kind === "subagent"
          ? "子代理"
          : undefined,
    parentThreadId: classified.parentThreadId,
    segmentCount,
    stats,
    meta: normalizeMeta(userMeta),
    ...(Object.keys(rawMeta).length ? { rawMeta } : {}),
    environmentInfo,
    systemInstruction,
    citations: [],
    pendingInputs: [],
    messages,
  };
}
