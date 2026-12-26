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
  QuestionPromptItem,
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

interface PendingTurnState {
  turnNumber: number;
  startedAt?: string;
  model?: string;
  reasoningEffort?: string;
  thoughtTexts: string[];
  toolCalls: ToolCallStep[];
  agentTexts: string[];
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
    const answerText = cleanCodexModelText(pending.agentTexts.join("\n\n"));
    if (
      !thoughtText &&
      pending.toolCalls.length === 0 &&
      pending.questionPrompts.length === 0 &&
      !answerText &&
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
      text: answerText,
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

  const ensurePendingTurn = (timestamp?: string): PendingTurnState => {
    if (!pending) {
      if (turnNumber === 0) turnNumber = 1;
      pending = {
        turnNumber,
        startedAt: timestamp,
        model: currentModel || undefined,
        reasoningEffort: currentEffort || undefined,
        thoughtTexts: [],
        toolCalls: [],
        agentTexts: [],
        questionPrompts: [],
      };
    }
    if (!pending.startedAt && timestamp) pending.startedAt = timestamp;
    if (!pending.model && currentModel) pending.model = currentModel;
    if (!pending.reasoningEffort && currentEffort) {
      pending.reasoningEffort = currentEffort;
    }
    return pending;
  };

  let latestThreadName = "";
  for (const segment of segments) {
    if (typeof segment.sizeBytes === "number" && !seed.sizeBytes) {
      totalSizeBytes += segment.sizeBytes;
    }

    const parsedEvents: Array<Record<string, unknown>> = [];
    let hasItemCompletedChat = false;

    for (const line of segment.lines) {
      const obj = safeJsonParse(line);
      if (!obj) continue;
      if (
        typeof segment.endOrdinalExclusive === "number" &&
        typeof obj.ordinal === "number" &&
        obj.ordinal >= segment.endOrdinalExclusive
      ) {
        continue;
      }
      if (
        obj.type === "event_msg" &&
        obj.payload &&
        typeof obj.payload === "object"
      ) {
        const pl = obj.payload as Record<string, unknown>;
        if (
          pl.type === "item_completed" &&
          pl.item &&
          typeof pl.item === "object"
        ) {
          const itType = (pl.item as Record<string, unknown>).type;
          if (itType === "UserMessage" || itType === "AgentMessage") {
            hasItemCompletedChat = true;
          }
        }
      }
      parsedEvents.push(obj);
    }

    const pendingResponseCalls = new Map<string, ToolCallStep>();

    // 当 segment 使用 item_completed 时，预收集 response_item 用户消息中的内联 data:image 供断链本地图兜底回填
    const responseInlineDataUrlsByTurn: string[][] = [];
    if (hasItemCompletedChat) {
      for (const obj of parsedEvents) {
        if (obj.type !== "response_item" || !obj.payload || typeof obj.payload !== "object") {
          continue;
        }
        const pl = obj.payload as Record<string, unknown>;
        if (pl.type !== "message" || pl.role !== "user") continue;
        const parsedResp = extractUserContentAndAttachments(pl.content);
        if (!hasUserContent(parsedResp)) continue;
        const dataUrls = parsedResp.attachments
          .filter((att) => att.kind === "image" && Boolean(att.dataUrl))
          .map((att) => att.dataUrl as string);
        responseInlineDataUrlsByTurn.push(dataUrls);
      }
    }
    let segUserTurnCursor = 0;

    let segFirstTotal: number | undefined;
    let segFirstStepTotal = 0;
    let segPeakTotal = 0;
    let segUserTokens = 0;
    let segModelTokens = 0;
    let segThoughtTokens = 0;

    for (const obj of parsedEvents) {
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

        if (msgType === "turn_aborted") {
          const turnState = ensurePendingTurn(ts);
          turnState.errorMessage =
            typeof pl.reason === "string" && pl.reason.trim()
              ? `本轮已中止 (${pl.reason.trim()})`
              : "本轮执行已中止";
          continue;
        }

        if (
          hasItemCompletedChat &&
          msgType === "item_completed" &&
          pl.item &&
          typeof pl.item === "object"
        ) {
          const item = pl.item as Record<string, unknown>;
          const itemType = typeof item.type === "string" ? item.type : "";

          if (itemType === "UserMessage") {
            const user = extractUserContentAndAttachments(item.content);
            if (!hasUserContent(user)) continue;
            const { text, attachments, questionReplies, annotations } = user;
            const respDataUrls =
              responseInlineDataUrlsByTurn[segUserTurnCursor] ?? [];
            segUserTurnCursor += 1;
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
            flushPendingModel();
            turnNumber += 1;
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
            pending = {
              turnNumber,
              startedAt: ts,
              model: currentModel || undefined,
              reasoningEffort: currentEffort || undefined,
              thoughtTexts: [],
              toolCalls: [],
              agentTexts: [],
              questionPrompts: [],
            };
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
            const aText = extractAgentTextFromContent(item.content).trim();
            if (aText) {
              ensurePendingTurn(ts).agentTexts.push(aText);
            }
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

        if (hasItemCompletedChat) continue;

        if (rType === "message" && role === "user") {
          const user = extractUserContentAndAttachments(pl.content);
          if (!hasUserContent(user)) continue;
          const { text, attachments, questionReplies, annotations } = user;
          flushPendingModel();
          turnNumber += 1;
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
          pending = {
            turnNumber,
            startedAt: ts,
            model: currentModel || undefined,
            reasoningEffort: currentEffort || undefined,
            thoughtTexts: [],
            toolCalls: [],
            agentTexts: [],
            questionPrompts: [],
          };
          continue;
        }

        if (rType === "message" && role === "assistant") {
          const aText = extractAgentTextFromContent(pl.content).trim();
          if (aText) {
            ensurePendingTurn(ts).agentTexts.push(aText);
          }
          continue;
        }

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
        const extracted = extractMatchingQuestionPrompts(
          prevMsg.text,
          unmatchedReplies,
        );
        if (extracted.prompts.length > 0) {
          prevMsg.text = extracted.text;
          prevMsg.questionPrompts = [
            ...existingPrompts,
            ...extracted.prompts,
          ];
        }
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
      const stripped = extractMatchingQuestionPrompts(msg.text, stripTargets);
      if (stripped.prompts.length > 0) {
        msg.text = stripped.text;
      }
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
    environmentInfo,
    systemInstruction,
    citations: [],
    pendingInputs: [],
    messages,
  };
}
