import {
  extractThoughtSteps,
  normalizeMeta,
  parseValidIso,
} from "../markdown-export";
import { stripVerbatimPrefix, truncateText } from "../text-utils";
import {
  cleanAntigravityUserText,
  parseAntigravityAnnotations,
} from "./message-cleaner";
import type {
  ChatMessage,
  ConversationDetail,
  ConversationMeta,
  ConversationStats,
  EnvironmentInfoItem,
  QuestionPromptItem,
  ThreadKind,
  ThoughtBlock,
  ToolCallFileChange,
  ToolCallStep,
} from "../types";

export interface AntigravityFtsChunk {
  userBody?: string;
  agentBody?: string;
}

export interface AntigravityTranscriptSeed {
  id: string;
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  title?: string;
  preview?: string;
  stepCount?: number;
  lastModifiedTime?: string;
  workspaceUris?: string[];
  source?: string;
  agentName?: string;
  parentConversationId?: string;
  nestingDepth?: number;
  lastUserInputTime?: string;
  clientChannel?: "desktop" | "cli";
  appDataDir?: string;
  ftsChunks?: AntigravityFtsChunk[];
}

interface PendingAntigravityTurn {
  turnNumber: number;
  startedAt?: string;
  endedAt?: string;
  model?: string;
  thoughtTexts: string[];
  agentTexts: string[];
  toolCalls: ToolCallStep[];
  pendingToolQueue: ToolCallStep[];
  questionPrompts: QuestionPromptItem[];
  pendingAskCount: number;
  pendingError?: string;
  outputTokens: number;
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

function tryParseJsonString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
}

function readStringArg(
  args: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}

export function decodeFileUri(uriOrPath: string): string {
  const trimmed = uriOrPath.trim();
  if (!trimmed) return "";
  if (!/^file:\/\//i.test(trimmed)) {
    return stripVerbatimPrefix(trimmed);
  }
  try {
    const url = new URL(trimmed);
    let pathname = decodeURIComponent(url.pathname);
    if (/^\/[A-Za-z]:/.test(pathname)) {
      pathname = pathname.slice(1);
    }
    return stripVerbatimPrefix(pathname);
  } catch {
    return stripVerbatimPrefix(trimmed.replace(/^file:\/\/\/?/i, ""));
  }
}

export function formatAntigravityModelLabel(model?: string | null): string {
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw) return "Antigravity";
  if (/^MODEL_PLACEHOLDER_/i.test(raw)) {
    const suffix = raw.replace(/^MODEL_PLACEHOLDER_/i, "");
    return `Antigravity (${suffix})`;
  }
  const hasThinking = /-thinking$/i.test(raw);
  const cleaned = raw.replace(/-thinking$/i, "").trim();
  const parts = cleaned.split("-").filter(Boolean);
  const pretty: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cur = parts[i];
    const next = parts[i + 1];
    if (/^\d+$/.test(cur) && next && /^\d+$/.test(next)) {
      pretty.push(`${cur}.${next}`);
      i += 1;
    } else {
      pretty.push(cur.charAt(0).toUpperCase() + cur.slice(1));
    }
  }
  const label = pretty.join(" ");
  return hasThinking ? `${label} (Thinking)` : label;
}

export function extractAntigravityUserText(raw: string): string {
  return cleanAntigravityUserText(raw);
}

function stripGenericTimestamps(raw: string): {
  text: string;
  createdAt?: string;
  completedAt?: string;
} {
  let rest = raw.replace(/\r\n/g, "\n");
  let createdAt: string | undefined;
  let completedAt: string | undefined;

  const createdMatch = rest.match(/^Created At:\s*([^\n]+)\n?/i);
  if (createdMatch) {
    createdAt = parseValidIso(createdMatch[1]?.trim());
    rest = rest.slice(createdMatch[0].length);
  }
  const completedMatch = rest.match(/^Completed At:\s*([^\n]+)\n?/i);
  if (completedMatch) {
    completedAt = parseValidIso(completedMatch[1]?.trim());
    rest = rest.slice(completedMatch[0].length);
  }

  return {
    text: rest.trim(),
    createdAt,
    completedAt,
  };
}

function mapAntigravityToolCall(
  rawCall: Record<string, unknown>,
  fallbackId: string,
): ToolCallStep {
  const name =
    typeof rawCall.name === "string" && rawCall.name.trim()
      ? rawCall.name.trim()
      : "Tool";
  const rawArgs =
    rawCall.args && typeof rawCall.args === "object"
      ? (rawCall.args as Record<string, unknown>)
      : {};
  const normalizedArgs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawArgs)) {
    normalizedArgs[k] = tryParseJsonString(v);
  }

  if (
    name === "run_command" ||
    name === "send_command_input" ||
    name === "command_status"
  ) {
    const cmd = readStringArg(normalizedArgs, "CommandLine", "Input", "Command");
    const summary = readStringArg(normalizedArgs, "toolSummary");
    const title =
      summary || firstLine(cmd, 96) || (name === "run_command" ? "命令执行" : name);
    return {
      id: fallbackId,
      kind: "command",
      title,
      input: cmd ? truncateText(cmd) : stringifyCompact(normalizedArgs),
    };
  }

  if (
    name === "edit_file" ||
    name === "replace_file_content" ||
    name === "multi_replace_file_content" ||
    name === "write_file" ||
    name === "write_to_file"
  ) {
    const rawPath = readStringArg(
      normalizedArgs,
      "Path",
      "TargetFile",
      "AbsolutePath",
    );
    const cleanPath = stripVerbatimPrefix(rawPath);
    const kind =
      name === "write_file" || name === "write_to_file" ? "create" : "update";
    let diff: string | undefined;
    const target = normalizedArgs.Target;
    const replacement = normalizedArgs.Replacement;
    const targetContent = normalizedArgs.TargetContent;
    const replacementContent = normalizedArgs.ReplacementContent;
    const codeContent = normalizedArgs.CodeContent ?? normalizedArgs.Content;

    if (typeof target === "string" || typeof replacement === "string") {
      diff = truncateText(
        `- ${typeof target === "string" ? target : ""}\n+ ${typeof replacement === "string" ? replacement : ""}`,
      );
    } else if (
      typeof targetContent === "string" ||
      typeof replacementContent === "string"
    ) {
      diff = truncateText(
        `- ${typeof targetContent === "string" ? targetContent : ""}\n+ ${typeof replacementContent === "string" ? replacementContent : ""}`,
      );
    } else if (typeof codeContent === "string") {
      diff = truncateText(codeContent);
    } else if (Array.isArray(normalizedArgs.Edits)) {
      diff = stringifyCompact(normalizedArgs.Edits);
    }

    const files: ToolCallFileChange[] = cleanPath
      ? [{ path: cleanPath, kind, diff }]
      : [];
    return {
      id: fallbackId,
      kind: "fileChange",
      title: cleanPath ? `${name}: ${formatBasename(cleanPath)}` : name,
      files: files.length > 0 ? files : undefined,
      input: cleanPath ? undefined : stringifyCompact(normalizedArgs),
    };
  }

  if (name === "invoke_subagent" || name === "send_message" || name === "swarm") {
    const role = readStringArg(
      normalizedArgs,
      "Role",
      "TypeName",
      "name",
      "action",
      "Recipient",
    );
    const prompt = readStringArg(
      normalizedArgs,
      "Prompt",
      "Message",
      "brief",
    );
    return {
      id: fallbackId,
      kind: "subAgent",
      title: role ? `子代理 (${role})` : `子代理: ${name}`,
      input: prompt ? truncateText(prompt) : stringifyCompact(normalizedArgs),
    };
  }

  if (name === "search_web" || name === "read_url_content") {
    const query = readStringArg(normalizedArgs, "query", "Url", "url");
    return {
      id: fallbackId,
      kind: "other",
      title: query ? `${name}: ${firstLine(query, 72)}` : name,
      input: stringifyCompact(normalizedArgs),
    };
  }

  if (name.startsWith("mcp_") || name.includes("mcp")) {
    return {
      id: fallbackId,
      kind: "mcp",
      title: name,
      input: stringifyCompact(normalizedArgs),
    };
  }

  const targetHint = readStringArg(
    normalizedArgs,
    "Path",
    "AbsolutePath",
    "File",
    "Query",
    "Pattern",
    "SearchPath",
    "DirectoryPath",
    "Action",
    "focus",
  );
  const formattedHint =
    targetHint && (targetHint.includes("/") || targetHint.includes("\\"))
      ? formatBasename(targetHint)
      : targetHint;

  return {
    id: fallbackId,
    kind: "other",
    title: formattedHint ? `${name}: ${firstLine(formattedHint, 72)}` : name,
    input: stringifyCompact(normalizedArgs),
  };
}

function buildAntigravityDetail(
  seed: AntigravityTranscriptSeed,
  messages: ChatMessage[],
  stats: ConversationStats,
  startedAt: string | undefined,
  endedAt: string | undefined,
  currentModel: string,
  userMeta?: Partial<ConversationMeta> | null,
): ConversationDetail {
  const workspacePaths = (seed.workspaceUris ?? [])
    .map(decodeFileUri)
    .filter(Boolean);
  const primaryCwd = workspacePaths[0] || "";
  const isCli =
    seed.clientChannel === "cli" ||
    Boolean(seed.source && /cli/i.test(seed.source)) ||
    Boolean(seed.appDataDir && /antigravity-cli/i.test(seed.appDataDir));
  const clientChannel: "desktop" | "cli" = isCli ? "cli" : "desktop";
  const clientChannelLabel = isCli ? "CLI" : "IDE";

  const isSubagent =
    Boolean(seed.parentConversationId) || (seed.nestingDepth ?? 0) > 0;
  const threadKind: ThreadKind = isSubagent ? "subagent" : "user";
  const threadKindLabel = isSubagent ? "子代理" : undefined;

  const firstUserMsg = messages.find(
    (m) => m.role === "user" && (m.text.trim() || (m.annotations?.length ?? 0) > 0),
  );
  const firstPrompt = firstUserMsg?.text.trim()
    ? firstUserMsg.text
    : (firstUserMsg?.annotations?.length ?? 0) > 0
      ? firstUserMsg!.annotations!.map((a) => a.comment).join(" ")
      : seed.preview ?? "";
  let cleanedSeedPreview = seed.preview ?? "";
  if (cleanedSeedPreview.includes("Comments on artifact URI:")) {
    const parsedSeed = parseAntigravityAnnotations(cleanedSeedPreview);
    cleanedSeedPreview =
      parsedSeed.text ||
      parsedSeed.annotations.map((a) => a.comment).join(" ");
  }
  const previewFlat = (cleanedSeedPreview || firstPrompt)
    .replace(/\s+/g, " ")
    .trim();
  const preview =
    previewFlat.length <= 150 ? previewFlat : `${previewFlat.slice(0, 148)}…`;
  const title =
    seed.title?.trim() ||
    firstLine(firstPrompt, 72) ||
    `Antigravity ${seed.id.slice(0, 8)}`;

  const modelLabel = formatAntigravityModelLabel(currentModel);
  const sourceUri = `conversation://${seed.id}`;

  const environmentInfo: EnvironmentInfoItem[] = [
    {
      label: "运行入口",
      value: seed.source ? `${clientChannelLabel} (${seed.source})` : clientChannelLabel,
      mono: true,
    },
    {
      label: "工作区路径",
      value: workspacePaths.length > 0 ? workspacePaths.join(" ; ") : "-",
      mono: true,
    },
    {
      label: "主模型",
      value: currentModel || "-",
      mono: true,
    },
    ...(seed.agentName
      ? [
          {
            label: "代理名称",
            value: seed.agentName,
            mono: true,
          },
        ]
      : []),
    ...(seed.parentConversationId
      ? [
          {
            label: "父会话 ID",
            value: seed.parentConversationId,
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

  const finalUpdatedAt =
    endedAt ||
    parseValidIso(seed.lastModifiedTime) ||
    parseValidIso(seed.lastUserInputTime) ||
    seed.updatedAt;

  return {
    id: seed.id,
    source: "antigravity",
    filename: seed.filename,
    title,
    model: currentModel || "antigravity",
    modelLabel,
    sizeBytes: seed.sizeBytes,
    updatedAt: finalUpdatedAt,
    startedAt: startedAt || finalUpdatedAt,
    endedAt: endedAt || finalUpdatedAt,
    preview,
    hasSystemInstruction: false,
    searchEnabled: false,
    sourceUri,
    cwd: primaryCwd || undefined,
    archived: false,
    clientChannel,
    clientChannelLabel,
    threadKind,
    ...(threadKindLabel ? { threadKindLabel } : {}),
    ...(seed.parentConversationId
      ? { parentThreadId: seed.parentConversationId }
      : {}),
    stats,
    meta: normalizeMeta(userMeta),
    environmentInfo,
    systemInstruction: "",
    citations: [],
    pendingInputs: [],
    messages,
  };
}

/**
 * 解析 Antigravity 的 `transcript_full.jsonl` / `transcript.jsonl` 为通用 `ConversationDetail`。
 */
export function parseAntigravityTranscript(
  rawText: string,
  seed: AntigravityTranscriptSeed,
  userMeta?: Partial<ConversationMeta> | null,
): ConversationDetail | null {
  const lines = rawText.split(/\r?\n/);
  const messages: ChatMessage[] = [];

  let currentModel = "";
  let startedAt: string | undefined;
  let endedAt: string | undefined;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let turnNumber = 0;
  let pending: PendingAntigravityTurn | null = null;

  const trackTimestamp = (iso?: string) => {
    if (!iso) return;
    if (!startedAt || iso < startedAt) startedAt = iso;
    if (!endedAt || iso > endedAt) endedAt = iso;
    if (pending) {
      if (!pending.startedAt || iso < pending.startedAt) pending.startedAt = iso;
      if (!pending.endedAt || iso > pending.endedAt) pending.endedAt = iso;
    }
  };

  const flushPendingModel = () => {
    if (!pending) return;
    const thoughtText = pending.thoughtTexts.join("\n\n").trim();
    const answerText = pending.agentTexts.join("\n\n").trim();
    const errorMessage =
      !answerText && pending.pendingError ? pending.pendingError : undefined;

    if (
      !thoughtText &&
      pending.toolCalls.length === 0 &&
      pending.questionPrompts.length === 0 &&
      !answerText &&
      !errorMessage
    ) {
      pending = null;
      return;
    }

    const thought: ThoughtBlock | undefined = thoughtText
      ? {
          text: thoughtText,
          tokenCount: 0,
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
      createTime: pending.endedAt || pending.startedAt,
      model: pending.model,
      thought,
      toolCalls: pending.toolCalls.length > 0 ? pending.toolCalls : undefined,
      questionPrompts:
        pending.questionPrompts.length > 0 ? pending.questionPrompts : undefined,
      errorMessage,
    });
    pending = null;
  };

  const ensurePendingTurn = (): PendingAntigravityTurn => {
    if (!pending) {
      if (turnNumber === 0) turnNumber = 1;
      pending = {
        turnNumber,
        model: currentModel || undefined,
        thoughtTexts: [],
        agentTexts: [],
        toolCalls: [],
        pendingToolQueue: [],
        questionPrompts: [],
        pendingAskCount: 0,
        outputTokens: 0,
      };
    }
    if (!pending.model && currentModel) {
      pending.model = currentModel;
    }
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

    const evType = typeof obj.type === "string" ? obj.type.trim().toUpperCase() : "";

    if (evType === "USER_INPUT") {
      flushPendingModel();
      const rawContent = typeof obj.content === "string" ? obj.content : "";
      const cleaned = extractAntigravityUserText(rawContent);
      const { text: userText, annotations } = parseAntigravityAnnotations(cleaned);
      if (!userText && annotations.length === 0) continue;

      turnNumber += 1;
      messages.push({
        id: `msg-${messages.length + 1}`,
        turnNumber,
        role: "user",
        text: userText,
        ...(annotations.length > 0 ? { annotations } : {}),
      });
      pending = {
        turnNumber,
        model: currentModel || undefined,
        thoughtTexts: [],
        agentTexts: [],
        toolCalls: [],
        pendingToolQueue: [],
        questionPrompts: [],
        pendingAskCount: 0,
        outputTokens: 0,
      };
      continue;
    }

    if (evType === "PLANNER_RESPONSE") {
      if (typeof obj.model === "string" && obj.model.trim()) {
        currentModel = obj.model.trim();
      }
      const turnState = ensurePendingTurn();
      if (currentModel) turnState.model = currentModel;

      const inTok =
        (typeof obj.input_tokens === "number" ? obj.input_tokens : 0) +
        (typeof obj.cache_read_tokens === "number" ? obj.cache_read_tokens : 0);
      const outTok =
        typeof obj.output_tokens === "number" ? obj.output_tokens : 0;
      totalInputTokens += inTok;
      totalOutputTokens += outTok;
      turnState.outputTokens += outTok;

      if (typeof obj.thinking === "string" && obj.thinking.trim()) {
        turnState.thoughtTexts.push(obj.thinking.trim());
      }

      if (Array.isArray(obj.tool_calls)) {
        for (const rawCall of obj.tool_calls) {
          if (!rawCall || typeof rawCall !== "object") continue;
          const callObj = rawCall as Record<string, unknown>;
          const step = mapAntigravityToolCall(
            callObj,
            `agy-tool-${turnState.turnNumber}-${turnState.toolCalls.length}`,
          );
          turnState.toolCalls.push(step);
          turnState.pendingToolQueue.push(step);
          if (callObj.name === "ask_question") {
            const parsedArgs = tryParseJsonString(callObj.args);
            const rawQuestions =
              parsedArgs && typeof parsedArgs === "object"
                ? (parsedArgs as Record<string, unknown>).questions
                : undefined;
            if (Array.isArray(rawQuestions)) {
              for (const rawQ of rawQuestions) {
                if (!rawQ || typeof rawQ !== "object") continue;
                const qObj = rawQ as Record<string, unknown>;
                const question =
                  typeof qObj.question === "string" ? qObj.question.trim() : "";
                const options = Array.isArray(qObj.options)
                  ? qObj.options
                      .map((o) => (typeof o === "string" ? o.trim() : String(o ?? "").trim()))
                      .filter(Boolean)
                  : [];
                if (question && options.length > 0) {
                  turnState.questionPrompts.push({ question, options });
                  turnState.pendingAskCount += 1;
                }
              }
            }
          }
        }
      }

      if (typeof obj.content === "string" && obj.content.trim()) {
        turnState.agentTexts.push(obj.content.trim());
        turnState.pendingError = undefined;
      }
      continue;
    }

    if (evType === "GENERIC") {
      const turnState = ensurePendingTurn();
      const rawContent = typeof obj.content === "string" ? obj.content : "";
      const stripped = stripGenericTimestamps(rawContent);
      trackTimestamp(stripped.createdAt);
      trackTimestamp(stripped.completedAt);

      const nextTool = turnState.pendingToolQueue.shift();
      if (nextTool) {
        nextTool.output = stripped.text ? truncateText(stripped.text) : undefined;
        nextTool.status = /^error[:\s]/i.test(stripped.text)
          ? "error"
          : "completed";
        if (nextTool.title === "ask_question" && turnState.pendingAskCount > 0) {
          const startIdx = Math.max(
            0,
            turnState.questionPrompts.length - turnState.pendingAskCount,
          );
          const ansRe = /^A(\d+)\s*:\s*(.+)$/gim;
          let ansMatch: RegExpExecArray | null;
          while ((ansMatch = ansRe.exec(stripped.text)) !== null) {
            const idx = Number(ansMatch[1]) - 1;
            const target = turnState.questionPrompts[startIdx + idx];
            if (target && ansMatch[2]?.trim()) {
              target.selectedAnswer = ansMatch[2].trim();
            }
          }
          turnState.pendingAskCount = 0;
        }
      }
      continue;
    }

    if (evType === "ERROR_MESSAGE") {
      const turnState = ensurePendingTurn();
      const errText =
        typeof obj.error === "string" && obj.error.trim()
          ? obj.error.trim()
          : typeof obj.content === "string" && obj.content.trim()
            ? obj.content.trim()
            : "";
      if (errText) {
        turnState.pendingError = errText;
      }
      continue;
    }
  }

  flushPendingModel();

  if (messages.length === 0) {
    // 先让来源查询 FTS。仅当已提供检索结果时才允许回退到标题占位。
    return seed.ftsChunks ? parseAntigravityFtsFallback(seed, userMeta) : null;
  }

  const userMsgs = messages.filter((m) => m.role === "user");
  const modelMsgs = messages.filter((m) => m.role === "model");
  const thoughtCount = modelMsgs.filter((m) => Boolean(m.thought)).length;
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
    attachmentCount: 0,
    toolCallCount,
    userTokens: totalInputTokens,
    modelTokens: totalOutputTokens,
    thoughtTokens: 0,
    totalTokens: totalInputTokens + totalOutputTokens,
    tokenBreakdownAvailable: totalInputTokens > 0 || totalOutputTokens > 0,
    charCount,
  };

  return buildAntigravityDetail(
    seed,
    messages,
    stats,
    startedAt,
    endedAt,
    currentModel,
    userMeta,
  );
}

/**
 * 当仅存在 SQLite 索引（`conversation_summaries` / `conversations_fts`）而无 JSONL 日志时，
 * 回退构造可读的 `ConversationDetail`。
 */
export function parseAntigravityFtsFallback(
  seed: AntigravityTranscriptSeed,
  userMeta?: Partial<ConversationMeta> | null,
): ConversationDetail | null {
  const messages: ChatMessage[] = [];
  let turnNumber = 0;

  for (const chunk of seed.ftsChunks ?? []) {
    const rawUserText = extractAntigravityUserText(chunk.userBody || "");
    const { text: userText, annotations } = parseAntigravityAnnotations(rawUserText);
    const agentText = chunk.agentBody?.trim() || "";
    if (!userText && annotations.length === 0 && !agentText) continue;
    turnNumber += 1;
    if (userText || annotations.length > 0) {
      messages.push({
        id: `msg-${messages.length + 1}`,
        turnNumber,
        role: "user",
        text: userText,
        ...(annotations.length > 0 ? { annotations } : {}),
      });
    }
    if (agentText) {
      messages.push({
        id: `msg-${messages.length + 1}`,
        turnNumber,
        role: "model",
        text: agentText,
      });
    }
  }

  if (messages.length === 0 && (seed.title || seed.preview)) {
    messages.push({
      id: "msg-1",
      turnNumber: 1,
      role: "user",
      text: seed.preview?.trim() || seed.title?.trim() || seed.id,
    });
  }

  if (messages.length === 0) {
    return null;
  }

  const userMsgs = messages.filter((m) => m.role === "user");
  const modelMsgs = messages.filter((m) => m.role === "model");
  const charCount = messages.reduce((acc, m) => acc + m.text.length, 0);

  const stats: ConversationStats = {
    turnCount: Math.max(1, seed.stepCount ?? 0, userMsgs.length),
    userMessageCount: userMsgs.length,
    modelMessageCount: modelMsgs.length,
    thoughtCount: 0,
    groundingCount: 0,
    attachmentCount: 0,
    toolCallCount: 0,
    userTokens: 0,
    modelTokens: 0,
    thoughtTokens: 0,
    totalTokens: 0,
    tokenBreakdownAvailable: false,
    charCount,
  };

  return buildAntigravityDetail(
    seed,
    messages,
    stats,
    parseValidIso(seed.lastModifiedTime),
    parseValidIso(seed.lastModifiedTime),
    "antigravity",
    userMeta,
  );
}
