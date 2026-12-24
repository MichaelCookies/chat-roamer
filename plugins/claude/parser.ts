import {
  extractThoughtSteps,
  normalizeMeta,
  parseValidIso,
} from "../../shared/markdown-export";
import { stripVerbatimPrefix, truncateText } from "../../shared/text-utils";
import { cleanClaudeUserText } from "../lib/message-cleaner";
import type {
  ChatMessage,
  ConversationDetail,
  ConversationMeta,
  ConversationStats,
  EnvironmentInfoItem,
  MessageAttachment,
  QuestionPromptItem,
  ThoughtBlock,
  ThreadKind,
  ToolCallFileChange,
  ToolCallStep,
} from "../../shared/types";

export interface ClaudeFileSeed {
  id: string;
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  customTitle?: string;
  projectSlug?: string;
  isSubagent?: boolean;
  parentSessionId?: string;
}

interface PendingClaudeTurn {
  turnNumber: number;
  startedAt?: string;
  model?: string;
  thoughtTexts: string[];
  agentTexts: string[];
  toolCalls: ToolCallStep[];
  questionPrompts: QuestionPromptItem[];
  errorMessage?: string;
  outputTokens: number;
  thoughtTokens: number;
}

interface MessageUsageSnapshot {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
}

function formatBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

function firstLine(text: string, maxLen = 90): string {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return "";
  return line.length <= maxLen ? line : `${line.slice(0, maxLen - 2)}…`;
}

function stringifyCompact(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    return value.trim() ? truncateText(value.trim()) : undefined;
  }
  try {
    const json = JSON.stringify(value, null, 2);
    return json ? truncateText(json) : undefined;
  } catch {
    return String(value);
  }
}

function isSyntheticClaudeModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (!normalized) return true;
  if (normalized === "<synthetic>" || normalized === "synthetic") return true;
  return /^<[^>]+>$/.test(normalized);
}

export function formatClaudeModelLabel(model?: string | null): string {
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw || isSyntheticClaudeModel(raw)) return "Claude";
  const has1m = /\[1m\]/i.test(raw);
  const cleaned = raw.replace(/\[1m\]/gi, "").trim();
  const parts = cleaned
    .split("-")
    .filter((p) => !/^\d{8}$/.test(p));

  const prettyParts: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cur = parts[i];
    const next = parts[i + 1];
    if (/^\d+$/.test(cur) && next && /^\d+$/.test(next)) {
      prettyParts.push(`${cur}.${next}`);
      i += 1;
    } else {
      prettyParts.push(cur.charAt(0).toUpperCase() + cur.slice(1));
    }
  }
  const label = prettyParts.join(" ");
  return has1m ? `${label} (1M)` : label;
}

function mapClaudeToolUse(
  block: Record<string, unknown>,
  fallbackId: string,
): ToolCallStep {
  const id =
    typeof block.id === "string" && block.id.trim() ? block.id.trim() : fallbackId;
  const name =
    typeof block.name === "string" && block.name.trim()
      ? block.name.trim()
      : "Tool";
  const inputObj =
    block.input && typeof block.input === "object"
      ? (block.input as Record<string, unknown>)
      : {};

  if (name === "Bash") {
    const cmd = typeof inputObj.command === "string" ? inputObj.command : "";
    const desc =
      typeof inputObj.description === "string" && inputObj.description.trim()
        ? inputObj.description.trim()
        : firstLine(cmd, 96) || "Bash 命令";
    return {
      id,
      kind: "command",
      title: desc,
      input: cmd ? truncateText(cmd) : stringifyCompact(inputObj),
    };
  }

  if (name === "Edit" || name === "Write" || name === "NotebookEdit") {
    const rawPath =
      typeof inputObj.file_path === "string"
        ? inputObj.file_path
        : typeof inputObj.notebook_path === "string"
          ? inputObj.notebook_path
          : "";
    const cleanPath = stripVerbatimPrefix(rawPath);
    const kind = name === "Write" ? "create" : "update";
    let diff: string | undefined;
    if (
      typeof inputObj.old_string === "string" ||
      typeof inputObj.new_string === "string"
    ) {
      const oldStr = typeof inputObj.old_string === "string" ? inputObj.old_string : "";
      const newStr = typeof inputObj.new_string === "string" ? inputObj.new_string : "";
      diff = truncateText(`- ${oldStr}\n+ ${newStr}`);
    } else if (typeof inputObj.content === "string") {
      diff = truncateText(inputObj.content);
    }
    const files: ToolCallFileChange[] = cleanPath
      ? [{ path: cleanPath, kind, diff }]
      : [];
    return {
      id,
      kind: "fileChange",
      title: cleanPath ? `${name}: ${formatBasename(cleanPath)}` : name,
      files: files.length > 0 ? files : undefined,
      input: cleanPath ? undefined : stringifyCompact(inputObj),
    };
  }

  if (name.startsWith("mcp__")) {
    return {
      id,
      kind: "mcp",
      title: name.replace(/^mcp__/, "").replace(/__/g, "."),
      input: stringifyCompact(inputObj),
    };
  }

  if (name === "Agent" || name === "Task") {
    const subType =
      typeof inputObj.subagent_type === "string" ? inputObj.subagent_type : "";
    const desc =
      typeof inputObj.description === "string" && inputObj.description.trim()
        ? inputObj.description.trim()
        : subType || "子代理";
    return {
      id,
      kind: "subAgent",
      title: `子代理: ${desc}`,
      input:
        typeof inputObj.prompt === "string"
          ? truncateText(inputObj.prompt)
          : stringifyCompact(inputObj),
    };
  }

  const targetHint =
    typeof inputObj.file_path === "string"
      ? formatBasename(inputObj.file_path)
      : typeof inputObj.pattern === "string"
        ? inputObj.pattern
        : typeof inputObj.query === "string"
          ? inputObj.query
          : typeof inputObj.url === "string"
            ? inputObj.url
            : "";

  return {
    id,
    kind: "other",
    title: targetHint ? `${name}: ${firstLine(targetHint, 72)}` : name,
    input: stringifyCompact(inputObj),
  };
}

function extractToolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return stringifyCompact(content) || "";
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      parts.push(item);
    } else if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      if (typeof obj.text === "string") parts.push(obj.text);
      else if (typeof obj.content === "string") parts.push(obj.content);
    }
  }
  return parts.join("\n");
}

function extractUserBlocks(content: unknown): {
  text: string;
  attachments: MessageAttachment[];
  toolResults: Array<{ toolUseId: string; output: string; isError: boolean }>;
  hasNonToolContent: boolean;
} {
  if (typeof content === "string") {
    const cleaned = cleanClaudeUserText(content);
    return {
      text: cleaned,
      attachments: [],
      toolResults: [],
      hasNonToolContent: cleaned.length > 0,
    };
  }
  if (!Array.isArray(content)) {
    return {
      text: "",
      attachments: [],
      toolResults: [],
      hasNonToolContent: false,
    };
  }

  const texts: string[] = [];
  const attachments: MessageAttachment[] = [];
  const toolResults: Array<{
    toolUseId: string;
    output: string;
    isError: boolean;
  }> = [];

  for (const raw of content) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as Record<string, unknown>;
    const bType = typeof block.type === "string" ? block.type : "";
    if (bType === "tool_result") {
      const toolUseId =
        typeof block.tool_use_id === "string" ? block.tool_use_id : "";
      if (toolUseId) {
        toolResults.push({
          toolUseId,
          output: truncateText(extractToolResultText(block.content)),
          isError: Boolean(block.is_error),
        });
      }
      continue;
    }

    if (bType === "text" && typeof block.text === "string" && block.text.trim()) {
      texts.push(block.text.trim());
    } else if (bType === "image" && block.source && typeof block.source === "object") {
      const src = block.source as Record<string, unknown>;
      if (
        src.type === "base64" &&
        typeof src.data === "string" &&
        typeof src.media_type === "string"
      ) {
        attachments.push({
          kind: "image",
          mediaType: "image",
          label: "内嵌图片",
          mimeType: src.media_type,
          dataUrl: `data:${src.media_type};base64,${src.data}`,
        });
      }
    }
  }

  const text = cleanClaudeUserText(texts.join("\n\n"));
  return {
    text,
    attachments,
    toolResults,
    hasNonToolContent: text.length > 0 || attachments.length > 0,
  };
}

/**
 * 解析 Claude Desktop / Claude Code CLI 的 `.jsonl` 会话日志为通用 `ConversationDetail`。
 */
export function parseClaudeJsonl(
  rawText: string,
  seed: ClaudeFileSeed,
  userMeta?: Partial<ConversationMeta> | null,
): ConversationDetail | null {
  const lines = rawText.split(/\r?\n/);
  const messages: ChatMessage[] = [];
  const pendingToolsById = new Map<string, ToolCallStep>();
  const usageByMessageId = new Map<string, MessageUsageSnapshot>();

  let customTitle = seed.customTitle?.trim() || "";
  let lastPrompt = "";
  let cwd = "";
  let gitBranch = "";
  let cliVersion = "";
  let entrypoint = "";
  let currentModel = "";
  let startedAt: string | undefined;
  let endedAt: string | undefined;
  let isSidechain = Boolean(seed.isSubagent);
  let costStateUsage: {
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    totalCostUSD?: number;
  } | null = null;

  let turnNumber = 0;
  let pending: PendingClaudeTurn | null = null;

  const flushPendingModel = () => {
    if (!pending) return;
    const thoughtText = pending.thoughtTexts.join("\n\n").trim();
    const answerText = pending.agentTexts.join("\n\n").trim();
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

    const thought: ThoughtBlock | undefined = thoughtText
      ? {
          text: thoughtText,
          tokenCount: pending.thoughtTokens,
          createTime: pending.startedAt,
          steps: extractThoughtSteps(thoughtText),
        }
      : undefined;

    messages.push({
      id: `msg-${messages.length + 1}`,
      turnNumber: pending.turnNumber,
      role: "model",
      text: answerText,
      tokenCount: pending.outputTokens > 0 ? pending.outputTokens : undefined,
      createTime: pending.startedAt,
      model: pending.model,
      thought,
      toolCalls: pending.toolCalls.length > 0 ? pending.toolCalls : undefined,
      questionPrompts:
        pending.questionPrompts.length > 0 ? pending.questionPrompts : undefined,
      errorMessage: pending.errorMessage,
    });
    pending = null;
  };

  const ensurePendingTurn = (ts?: string): PendingClaudeTurn => {
    if (!pending) {
      if (turnNumber === 0) turnNumber = 1;
      pending = {
        turnNumber,
        startedAt: ts,
        model: currentModel || undefined,
        thoughtTexts: [],
        agentTexts: [],
        toolCalls: [],
        questionPrompts: [],
        outputTokens: 0,
        thoughtTokens: 0,
      };
    }
    if (!pending.startedAt && ts) pending.startedAt = ts;
    if (!pending.model && currentModel) pending.model = currentModel;
    return pending;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || !trimmed.startsWith("{")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const evType = typeof obj.type === "string" ? obj.type : "";
    const ts = parseValidIso(obj.timestamp);
    if (ts) {
      if (!startedAt || ts < startedAt) startedAt = ts;
      if (!endedAt || ts > endedAt) endedAt = ts;
    }

    if (typeof obj.cwd === "string" && obj.cwd.trim()) {
      cwd = stripVerbatimPrefix(obj.cwd);
    }
    if (
      typeof obj.gitBranch === "string" &&
      obj.gitBranch.trim() &&
      obj.gitBranch !== "HEAD"
    ) {
      gitBranch = obj.gitBranch.trim();
    }
    if (typeof obj.version === "string" && obj.version.trim()) {
      cliVersion = obj.version.trim();
    }
    if (typeof obj.entrypoint === "string" && obj.entrypoint.trim()) {
      entrypoint = obj.entrypoint.trim();
    }
    if (obj.isSidechain === true) {
      isSidechain = true;
    }

    if (evType === "custom-title" && typeof obj.customTitle === "string") {
      customTitle = obj.customTitle.trim();
      continue;
    }
    if (
      evType === "agent-name" &&
      !customTitle &&
      typeof obj.agentName === "string"
    ) {
      customTitle = obj.agentName.trim();
      continue;
    }
    if (evType === "last-prompt" && typeof obj.lastPrompt === "string") {
      lastPrompt = obj.lastPrompt.trim();
      continue;
    }
    if (evType === "cost-state" && obj.modelUsage && typeof obj.modelUsage === "object") {
      let inSum = 0;
      let outSum = 0;
      let thinkSum = 0;
      for (const mUsage of Object.values(
        obj.modelUsage as Record<string, Record<string, unknown>>,
      )) {
        if (!mUsage || typeof mUsage !== "object") continue;
        inSum +=
          (typeof mUsage.inputTokens === "number" ? mUsage.inputTokens : 0) +
          (typeof mUsage.cacheCreationInputTokens === "number"
            ? mUsage.cacheCreationInputTokens
            : 0) +
          (typeof mUsage.cacheReadInputTokens === "number"
            ? mUsage.cacheReadInputTokens
            : 0);
        outSum +=
          typeof mUsage.outputTokens === "number" ? mUsage.outputTokens : 0;
        thinkSum +=
          typeof mUsage.thinkingTokens === "number" ? mUsage.thinkingTokens : 0;
      }
      costStateUsage = {
        inputTokens: inSum,
        outputTokens: outSum,
        thinkingTokens: thinkSum,
        totalCostUSD:
          typeof obj.totalCostUSD === "number" ? obj.totalCostUSD : undefined,
      };
      continue;
    }

    if (evType === "system") {
      if (obj.subtype === "api_error" && typeof obj.error === "string") {
        ensurePendingTurn(ts).errorMessage = obj.error;
      }
      continue;
    }

    if (evType === "user") {
      if (obj.isMeta === true) continue;
      const msgObj =
        obj.message && typeof obj.message === "object"
          ? (obj.message as Record<string, unknown>)
          : null;
      if (!msgObj) continue;

      const parsed = extractUserBlocks(msgObj.content);
      for (const tr of parsed.toolResults) {
        const step = pendingToolsById.get(tr.toolUseId);
        if (step) {
          step.output = tr.output || undefined;
          step.status = tr.isError ? "error" : "completed";
        }
      }

      if (!parsed.hasNonToolContent) {
        continue;
      }

      flushPendingModel();
      turnNumber += 1;
      messages.push({
        id: `msg-${messages.length + 1}`,
        turnNumber,
        role: "user",
        text: parsed.text,
        createTime: ts,
        ...(parsed.attachments.length > 0
          ? { attachments: parsed.attachments }
          : {}),
      });
      pending = {
        turnNumber,
        startedAt: ts,
        model: currentModel || undefined,
        thoughtTexts: [],
        agentTexts: [],
        toolCalls: [],
        questionPrompts: [],
        outputTokens: 0,
        thoughtTokens: 0,
      };
      continue;
    }

    if (evType === "assistant") {
      const msgObj =
        obj.message && typeof obj.message === "object"
          ? (obj.message as Record<string, unknown>)
          : null;
      if (!msgObj) continue;

      if (typeof msgObj.model === "string") {
        const candidateModel = msgObj.model.trim();
        if (candidateModel && !isSyntheticClaudeModel(candidateModel)) {
          currentModel = candidateModel;
        }
      }

      const turnState = ensurePendingTurn(ts);
      if (currentModel && !isSyntheticClaudeModel(currentModel)) {
        turnState.model = currentModel;
      }

      const apiMsgId =
        typeof msgObj.id === "string" && msgObj.id.trim()
          ? msgObj.id.trim()
          : `anon-${messages.length}-${turnState.toolCalls.length}`;
      const usage =
        msgObj.usage && typeof msgObj.usage === "object"
          ? (msgObj.usage as Record<string, unknown>)
          : null;
      if (usage) {
        const inTok =
          (typeof usage.input_tokens === "number" ? usage.input_tokens : 0) +
          (typeof usage.cache_creation_input_tokens === "number"
            ? usage.cache_creation_input_tokens
            : 0) +
          (typeof usage.cache_read_input_tokens === "number"
            ? usage.cache_read_input_tokens
            : 0);
        const outTok =
          typeof usage.output_tokens === "number" ? usage.output_tokens : 0;
        const outDetails =
          usage.output_tokens_details &&
          typeof usage.output_tokens_details === "object"
            ? (usage.output_tokens_details as Record<string, unknown>)
            : null;
        const thinkTok =
          outDetails && typeof outDetails.thinking_tokens === "number"
            ? outDetails.thinking_tokens
            : 0;

        const prevSnap = usageByMessageId.get(apiMsgId);
        if (!prevSnap) {
          usageByMessageId.set(apiMsgId, {
            inputTokens: inTok,
            outputTokens: outTok,
            thinkingTokens: thinkTok,
          });
          turnState.outputTokens += outTok;
          turnState.thoughtTokens += thinkTok;
        } else {
          if (outTok > prevSnap.outputTokens) {
            turnState.outputTokens += outTok - prevSnap.outputTokens;
            prevSnap.outputTokens = outTok;
          }
          if (thinkTok > prevSnap.thinkingTokens) {
            turnState.thoughtTokens += thinkTok - prevSnap.thinkingTokens;
            prevSnap.thinkingTokens = thinkTok;
          }
          prevSnap.inputTokens = Math.max(prevSnap.inputTokens, inTok);
        }
      }

      const contentArr = Array.isArray(msgObj.content) ? msgObj.content : [];
      for (const rawBlock of contentArr) {
        if (!rawBlock || typeof rawBlock !== "object") continue;
        const block = rawBlock as Record<string, unknown>;
        const bType = typeof block.type === "string" ? block.type : "";
        if (bType === "thinking" && typeof block.thinking === "string") {
          const t = block.thinking.trim();
          if (t) turnState.thoughtTexts.push(t);
        } else if (bType === "text" && typeof block.text === "string") {
          const t = block.text.trim();
          if (t) turnState.agentTexts.push(t);
        } else if (bType === "tool_use") {
          const step = mapClaudeToolUse(
            block,
            `claude-tool-${turnState.toolCalls.length}`,
          );
          pendingToolsById.set(step.id, step);
          turnState.toolCalls.push(step);
          if (
            block.name === "AskUserQuestion" &&
            block.input &&
            typeof block.input === "object"
          ) {
            const rawQuestions = (block.input as Record<string, unknown>).questions;
            if (Array.isArray(rawQuestions)) {
              for (const rawQ of rawQuestions) {
                if (!rawQ || typeof rawQ !== "object") continue;
                const qObj = rawQ as Record<string, unknown>;
                const rawHeader =
                  typeof qObj.header === "string" ? qObj.header.trim() : "";
                const rawQuestion =
                  typeof qObj.question === "string" ? qObj.question.trim() : "";
                const question = rawQuestion || rawHeader;
                const header =
                  rawHeader && rawQuestion && rawHeader !== rawQuestion
                    ? rawHeader
                    : undefined;
                const rawOpts = Array.isArray(qObj.options) ? qObj.options : [];
                const options = rawOpts
                  .map((o) => {
                    if (typeof o === "string") return o.trim();
                    if (o && typeof o === "object") {
                      const label = (o as Record<string, unknown>).label;
                      if (typeof label === "string") return label.trim();
                    }
                    return String(o ?? "").trim();
                  })
                  .filter(Boolean);
                if (question && options.length > 0) {
                  turnState.questionPrompts.push({
                    ...(header ? { header } : {}),
                    question,
                    options,
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  flushPendingModel();

  if (messages.length === 0) {
    return null;
  }

  let totalUserTokens = 0;
  let totalOutputTokens = 0;
  let totalThoughtTokens = 0;
  if (costStateUsage) {
    totalUserTokens = costStateUsage.inputTokens;
    totalOutputTokens = costStateUsage.outputTokens;
    totalThoughtTokens = costStateUsage.thinkingTokens;
  } else {
    for (const snap of usageByMessageId.values()) {
      totalUserTokens += snap.inputTokens;
      totalOutputTokens += snap.outputTokens;
      totalThoughtTokens += snap.thinkingTokens;
    }
  }
  const totalModelTokens = Math.max(0, totalOutputTokens - totalThoughtTokens);

  const userMsgs = messages.filter((m) => m.role === "user");
  const modelMsgs = messages.filter((m) => m.role === "model");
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
    totalTokens: totalUserTokens + totalModelTokens + totalThoughtTokens,
    tokenBreakdownAvailable:
      totalUserTokens > 0 || totalModelTokens > 0 || totalThoughtTokens > 0,
    charCount,
  };

  const firstPrompt = userMsgs.find((m) => m.text.trim())?.text ?? lastPrompt;
  const previewFlat = firstPrompt.replace(/\s+/g, " ").trim();
  const preview =
    previewFlat.length <= 150 ? previewFlat : `${previewFlat.slice(0, 148)}…`;
  const title =
    customTitle ||
    firstLine(firstPrompt, 72) ||
    `Claude ${seed.id.slice(0, 8)}`;

  const epLower = entrypoint.toLowerCase();
  const clientChannel: "desktop" | "cli" = epLower.includes("desktop")
    ? "desktop"
    : "cli";
  const clientChannelLabel = clientChannel === "cli" ? "CLI" : "桌面端";
  const threadKind: ThreadKind = isSidechain ? "subagent" : "user";
  const modelLabel = formatClaudeModelLabel(currentModel);
  const sourceUri = `claude://sessions/${seed.id}`;

  const environmentInfo: EnvironmentInfoItem[] = [
    {
      label: "运行入口",
      value: entrypoint ? `${clientChannelLabel} (${entrypoint})` : clientChannelLabel,
      mono: true,
    },
    {
      label: "工作区路径 (cwd)",
      value: cwd || "-",
      mono: true,
    },
    {
      label: "模型版本",
      value: currentModel || "-",
      mono: true,
    },
    {
      label: "Git 分支 / 客户端版本",
      value: `${gitBranch || "-"}  ${cliVersion || "-"}`,
      mono: true,
    },
    ...(costStateUsage?.totalCostUSD !== undefined
      ? [
          {
            label: "API 估算费用",
            value: `$${costStateUsage.totalCostUSD.toFixed(4)}`,
            mono: true,
          },
        ]
      : []),
    {
      label: "会话 URI",
      value: sourceUri,
      mono: true,
    },
  ];

  return {
    id: seed.id,
    source: "claude",
    filename: seed.filename,
    title,
    model: currentModel || "claude",
    modelLabel,
    sizeBytes: seed.sizeBytes,
    updatedAt: endedAt || seed.updatedAt,
    startedAt,
    endedAt,
    preview,
    hasSystemInstruction: false,
    searchEnabled: false,
    sourceUri,
    cwd: cwd || undefined,
    gitBranch: gitBranch || undefined,
    archived: false,
    clientChannel,
    clientChannelLabel,
    threadKind,
    ...(threadKind === "subagent" ? { threadKindLabel: "子代理" } : {}),
    ...(seed.parentSessionId ? { parentThreadId: seed.parentSessionId } : {}),
    stats,
    meta: normalizeMeta(userMeta),
    environmentInfo,
    systemInstruction: "",
    citations: [],
    pendingInputs: [],
    messages,
  };
}
