import {
  extractThoughtSteps,
  normalizeMeta,
  parseValidIso,
} from "../../shared/markdown-export";
import { isScratchWorkspacePath } from "../../shared/scratch-workspace";
import { stripVerbatimPrefix, truncateText } from "../../shared/text-utils";
import type {
  ChatMessage,
  ConversationDetail,
  ConversationMeta,
  ConversationStats,
  EnvironmentInfoItem,
  MessageAttachment,
  QuestionPromptItem,
  QuestionReplyItem,
  ThoughtBlock,
  ThreadKind,
  ToolCallFileChange,
  ToolCallStep,
  UserAnnotationItem,
} from "../../shared/types";
import {
  cleanCodexModelText,
  cleanCodexPreviewText,
  cleanCodexUserMessage,
  codexUserPreview,
  extractMatchingQuestionPrompts,
} from "../lib/message-cleaner";

export { stripVerbatimPrefix };
export const truncateCodexText = truncateText;

const UUID_RE =
  /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
const CODEX_URI_RE =
  /codex:\/\/threads?\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

export interface CodexHistoryBase {
  threadId: string;
  endOrdinalExclusive?: number;
  endByteOffset?: number;
}

export interface CodexRolloutMeta {
  id: string;
  sessionId?: string;
  timestamp?: string;
  cwd?: string;
  isScratchWorkspace?: boolean;
  gitBranch?: string;
  originator?: string;
  cliVersion?: string;
  source?: unknown;
  threadSource?: string;
  historyMode?: string;
  historyBase?: CodexHistoryBase;
  baseInstructions?: string;
}

export interface CodexSegmentInput {
  segmentId?: string;
  lines: string[];
  endOrdinalExclusive?: number;
  endByteOffset?: number;
  sizeBytes?: number;
}

export interface CodexThreadSummarySeed {
  id: string;
  title?: string;
  updatedAt?: string;
  startedAt?: string;
  cwd?: string;
  isScratchWorkspace?: boolean;
  gitBranch?: string;
  archived?: boolean;
  source?: unknown;
  threadSource?: string | null;
  tokensUsed?: number;
  model?: string;
  reasoningEffort?: string;
  preview?: string;
  segmentCount?: number;
  sizeBytes?: number;
}

/**
 * 剥离 Windows 长路径前缀 `\\?\` 与 `file:///`。
 */
// stripVerbatimPrefix 已迁移至 shared/text-utils.ts 并从模块顶部重导出

/**
 * 从 `codex://threads/<id>`、`codex://thread/<id>` 或裸 UUID 提取线程 ID。
 */
export function parseCodexThreadLink(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const uriMatch = trimmed.match(CODEX_URI_RE);
  if (uriMatch) return uriMatch[1].toLowerCase();
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      trimmed,
    )
  ) {
    return trimmed.toLowerCase();
  }
  return null;
}

/**
 * 从文本或路径中查找首个合法的 UUID。
 */
export function extractUuid(input: string): string | null {
  const match = input.match(UUID_RE);
  return match ? match[1].toLowerCase() : null;
}

/**
 * 区分 Codex 用户主会话、子代理（subagent）与 Guardian 审查会话。
 */
export function classifyCodexThreadKind(
  source: unknown,
  threadSource?: string | null,
): { kind: ThreadKind; parentThreadId?: string } {
  const ts = typeof threadSource === "string" ? threadSource.trim() : "";
  if (ts === "guardian_review") {
    return { kind: "guardian" };
  }

  let parsedSource: unknown = source;
  if (typeof source === "string" && source.trim().startsWith("{")) {
    try {
      parsedSource = JSON.parse(source);
    } catch {
      parsedSource = source;
    }
  }

  if (parsedSource && typeof parsedSource === "object") {
    const sub = (parsedSource as Record<string, unknown>).subagent;
    if (sub && typeof sub === "object") {
      const subObj = sub as Record<string, unknown>;
      if (subObj.other === "guardian") {
        return { kind: "guardian" };
      }
      const spawn = subObj.thread_spawn;
      if (spawn && typeof spawn === "object") {
        const parentId = (spawn as Record<string, unknown>).parent_thread_id;
        return {
          kind: "subagent",
          parentThreadId:
            typeof parentId === "string" && parentId.trim()
              ? parentId.trim()
              : undefined,
        };
      }
      return { kind: "subagent" };
    }
  }

  if (ts === "subagent") {
    return { kind: "subagent" };
  }

  return { kind: "user" };
}

/**
 * 格式化 Codex 模型显示标签。
 */
export function formatCodexModelLabel(
  model?: string | null,
  reasoningEffort?: string | null,
): string {
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw) return "Codex";
  const pretty = raw
    .split("-")
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === "gpt" || lower === "codex" || lower === "ai") {
        return lower.toUpperCase();
      }
      if (/^o\d+$/i.test(lower)) return lower;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join("-");
  if (reasoningEffort && reasoningEffort.trim()) {
    return `${pretty} (${reasoningEffort.trim()})`;
  }
  return pretty;
}

function safeJsonParse(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * 解析 rollout JSONL 首行 `session_meta`，提取 `history_base` 分页指针与基础信息。
 */
export function parseRolloutMetaLine(line: string): CodexRolloutMeta | null {
  const obj = safeJsonParse(line);
  if (!obj || obj.type !== "session_meta") return null;
  const payload = obj.payload;
  if (!payload || typeof payload !== "object") return null;
  const pl = payload as Record<string, unknown>;
  const id =
    typeof pl.id === "string" && pl.id.trim()
      ? pl.id.trim()
      : typeof pl.session_id === "string"
        ? pl.session_id.trim()
        : "";
  if (!id) return null;

  let historyBase: CodexHistoryBase | undefined;
  const rawBase = pl.history_base;
  if (rawBase && typeof rawBase === "object") {
    const hb = rawBase as Record<string, unknown>;
    if (typeof hb.thread_id === "string" && hb.thread_id.trim()) {
      historyBase = {
        threadId: hb.thread_id.trim(),
        endOrdinalExclusive:
          typeof hb.end_ordinal_exclusive === "number" &&
          Number.isFinite(hb.end_ordinal_exclusive)
            ? hb.end_ordinal_exclusive
            : undefined,
        endByteOffset:
          typeof hb.end_byte_offset === "number" &&
          Number.isFinite(hb.end_byte_offset)
            ? hb.end_byte_offset
            : undefined,
      };
    }
  }

  let baseInstructions: string | undefined;
  const bi = pl.base_instructions;
  if (bi && typeof bi === "object") {
    const text = (bi as Record<string, unknown>).text;
    if (typeof text === "string" && text.trim()) {
      baseInstructions = text.trim();
    }
  }

  const git =
    pl.git && typeof pl.git === "object"
      ? (pl.git as Record<string, unknown>)
      : undefined;

  return {
    id,
    sessionId: typeof pl.session_id === "string" ? pl.session_id : undefined,
    timestamp: parseValidIso(pl.timestamp ?? obj.timestamp),
    cwd: typeof pl.cwd === "string" ? stripVerbatimPrefix(pl.cwd) : undefined,
    gitBranch:
      git && typeof git.branch === "string" && git.branch.trim()
        ? git.branch.trim()
        : undefined,
    originator:
      typeof pl.originator === "string" ? pl.originator : undefined,
    cliVersion:
      typeof pl.cli_version === "string" ? pl.cli_version : undefined,
    source: pl.source,
    threadSource:
      typeof pl.thread_source === "string" ? pl.thread_source : undefined,
    historyMode:
      typeof pl.history_mode === "string" ? pl.history_mode : undefined,
    historyBase,
    baseInstructions,
  };
}

function parseDurationMs(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.round(raw);
  }
  if (raw && typeof raw === "object") {
    const d = raw as Record<string, unknown>;
    const secs = typeof d.secs === "number" ? d.secs : 0;
    const nanos = typeof d.nanos === "number" ? d.nanos : 0;
    const total = Math.round(secs * 1000 + nanos / 1_000_000);
    return Number.isFinite(total) && total >= 0 ? total : undefined;
  }
  return undefined;
}

function normalizeCommandTitleAndInput(rawCmd: unknown): {
  title: string;
  input: string;
} {
  if (Array.isArray(rawCmd)) {
    const parts = rawCmd.map((p) => String(p));
    const joined = parts.join(" ");
    const cmdFlagIdx = parts.findIndex(
      (p) => p === "-Command" || p === "-c" || p === "-lc",
    );
    const script =
      cmdFlagIdx >= 0 && cmdFlagIdx + 1 < parts.length
        ? parts[cmdFlagIdx + 1]
        : joined;
    const firstLine = script
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    const title = firstLine
      ? firstLine.length <= 96
        ? firstLine
        : `${firstLine.slice(0, 94)}…`
      : "Shell 命令";
    return { title, input: truncateCodexText(script) };
  }
  const str = typeof rawCmd === "string" ? rawCmd.trim() : "";
  const firstLine = str
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return {
    title: firstLine
      ? firstLine.length <= 96
        ? firstLine
        : `${firstLine.slice(0, 94)}…`
      : "Shell 命令",
    input: truncateCodexText(str),
  };
}

function parseFileChanges(rawChanges: unknown): ToolCallFileChange[] {
  const files: ToolCallFileChange[] = [];
  if (Array.isArray(rawChanges)) {
    for (const entry of rawChanges) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const filePath = stripVerbatimPrefix(
        typeof item.path === "string" ? item.path : "",
      );
      let kind = "update";
      if (typeof item.kind === "string") {
        kind = item.kind;
      } else if (item.kind && typeof item.kind === "object") {
        const kType = (item.kind as Record<string, unknown>).type;
        if (typeof kType === "string") kind = kType;
      }
      const diff =
        typeof item.diff === "string"
          ? truncateCodexText(item.diff)
          : undefined;
      if (filePath) {
        files.push({ path: filePath, kind, diff });
      }
    }
    return files;
  }

  if (rawChanges && typeof rawChanges === "object") {
    for (const [rawPath, spec] of Object.entries(
      rawChanges as Record<string, unknown>,
    )) {
      const filePath = stripVerbatimPrefix(rawPath);
      const specObj =
        spec && typeof spec === "object"
          ? (spec as Record<string, unknown>)
          : {};
      const kind =
        typeof specObj.type === "string" ? specObj.type : "update";
      const diffText =
        typeof specObj.unified_diff === "string"
          ? specObj.unified_diff
          : typeof specObj.content === "string"
            ? specObj.content
            : undefined;
      files.push({
        path: filePath,
        kind,
        diff: diffText ? truncateCodexText(diffText) : undefined,
      });
    }
  }
  return files;
}

function stringifyCompact(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    return value.trim() ? truncateCodexText(value.trim()) : undefined;
  }
  try {
    const json = JSON.stringify(value, null, 2);
    return json ? truncateCodexText(json) : undefined;
  } catch {
    return String(value);
  }
}

function formatBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

function parseItemCompletedToToolStep(
  item: Record<string, unknown>,
  fallbackId: string,
): ToolCallStep | null {
  const type = typeof item.type === "string" ? item.type : "";
  const id =
    typeof item.id === "string" && item.id.trim() ? item.id : fallbackId;

  if (type === "CommandExecution") {
    const { title, input } = normalizeCommandTitleAndInput(item.command);
    const outputRaw =
      typeof item.aggregated_output === "string" ? item.aggregated_output : "";
    return {
      id,
      kind: "command",
      title,
      status: typeof item.status === "string" ? item.status : undefined,
      exitCode:
        typeof item.exit_code === "number" ? item.exit_code : undefined,
      durationMs: parseDurationMs(item.duration),
      input: input || undefined,
      output: outputRaw.trim() ? truncateCodexText(outputRaw.trim()) : undefined,
    };
  }

  if (type === "FileChange") {
    const files = parseFileChanges(item.changes);
    const summaryTitle =
      files.length === 1
        ? `${files[0].kind}: ${formatBasename(files[0].path)}`
        : files.length > 1
          ? `变更 ${files.length} 个文件（${files
              .slice(0, 2)
              .map((f) => formatBasename(f.path))
              .join(", ")}${files.length > 2 ? "…" : ""}）`
          : "文件变更";
    const outParts = [
      typeof item.stdout === "string" ? item.stdout.trim() : "",
      typeof item.stderr === "string" ? item.stderr.trim() : "",
    ].filter(Boolean);
    return {
      id,
      kind: "fileChange",
      title: summaryTitle,
      status: typeof item.status === "string" ? item.status : undefined,
      output:
        outParts.length > 0
          ? truncateCodexText(outParts.join("\n"))
          : undefined,
      files,
    };
  }

  if (type === "McpToolCall") {
    const server = typeof item.server === "string" ? item.server : "mcp";
    const tool = typeof item.tool === "string" ? item.tool : "call";
    return {
      id,
      kind: "mcp",
      title: `${server}.${tool}`,
      status: typeof item.status === "string" ? item.status : undefined,
      durationMs: parseDurationMs(item.duration),
      input: stringifyCompact(item.arguments),
      output: stringifyCompact(item.result),
    };
  }

  if (type === "ImageView") {
    const cleanPath = stripVerbatimPrefix(
      typeof item.path === "string" ? item.path : "",
    );
    return {
      id,
      kind: "imageView",
      title: `查看图片：${formatBasename(cleanPath || "image")}`,
      input: cleanPath || undefined,
    };
  }

  if (type === "SubAgentActivity" || type === "CollabAgentToolCall") {
    const label =
      typeof item.agentPath === "string" && item.agentPath.trim()
        ? item.agentPath.trim()
        : typeof item.tool === "string" && item.tool.trim()
          ? item.tool.trim()
          : type;
    const actionKind =
      typeof item.kind === "string" && item.kind.trim()
        ? `${item.kind.trim()}: `
        : "";
    return {
      id,
      kind: "subAgent",
      title: `子代理 ${actionKind}${label}`,
      status: typeof item.status === "string" ? item.status : undefined,
      input:
        typeof item.prompt === "string" && item.prompt.trim()
          ? truncateCodexText(item.prompt.trim())
          : undefined,
    };
  }

  return null;
}

const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif|bmp|avif);base64,/i;

function extractUserContentAndAttachments(
  content: unknown,
): {
  text: string;
  attachments: MessageAttachment[];
  questionReplies: QuestionReplyItem[];
  annotations: UserAnnotationItem[];
} {
  if (!Array.isArray(content)) {
    const raw = typeof content === "string" ? content : "";
    const cleaned = cleanCodexUserMessage(raw);
    return {
      text: cleaned.text,
      attachments: cleaned.extractedAttachments,
      questionReplies: cleaned.questionReplies,
      annotations: cleaned.annotations,
    };
  }
  const texts: string[] = [];
  const attachments: MessageAttachment[] = [];

  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const p = part as Record<string, unknown>;
    const pType = typeof p.type === "string" ? p.type : "";
    if (
      (pType === "text" || pType === "input_text") &&
      typeof p.text === "string"
    ) {
      if (p.text.trim()) texts.push(p.text);
    } else if (
      pType === "local_image" ||
      pType === "input_image" ||
      pType === "image"
    ) {
      const rawPath =
        typeof p.path === "string"
          ? p.path
          : typeof p.image_url === "string"
            ? p.image_url
            : typeof p.url === "string"
              ? p.url
              : "";
      const trimmedRaw = rawPath.trim();
      if (DATA_IMAGE_RE.test(trimmedRaw)) {
        const mimeMatch = trimmedRaw.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
        const rawLabel =
          typeof p.name === "string" && p.name.trim()
            ? p.name.trim()
            : typeof p.filename === "string" && p.filename.trim()
              ? p.filename.trim()
              : "内嵌图片";
        attachments.push({
          kind: "image",
          mediaType: "image",
          label: rawLabel,
          mimeType: mimeMatch?.[1]?.toLowerCase() || "image/png",
          dataUrl: trimmedRaw,
        });
      } else {
        const cleanPath = stripVerbatimPrefix(trimmedRaw);
        if (cleanPath) {
          attachments.push({
            kind: "image",
            mediaType: "image",
            label: formatBasename(cleanPath),
            id: cleanPath,
            url: `/api/sources/codex/attachment?path=${encodeURIComponent(cleanPath)}`,
          });
        }
      }
    }
  }

  const cleaned = cleanCodexUserMessage(texts.join("\n\n"), attachments);
  if (cleaned.extractedAttachments.length > 0) {
    attachments.push(...cleaned.extractedAttachments);
  }
  return {
    text: cleaned.text,
    attachments,
    questionReplies: cleaned.questionReplies,
    annotations: cleaned.annotations,
  };
}

// 预扫描和两种事件格式必须对“有效轮次”采用相同判定，否则后续图片会错位。
function hasUserContent(user: ReturnType<typeof extractUserContentAndAttachments>): boolean {
  return !!user.text || user.attachments.length > 0 || user.questionReplies.length > 0 || user.annotations.length > 0;
}

function extractAgentTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const texts: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const p = part as Record<string, unknown>;
    if (typeof p.text === "string" && p.text.trim()) {
      texts.push(p.text);
    }
  }
  return texts.join("\n\n");
}

function extractReasoningText(item: Record<string, unknown>): string {
  const parts: string[] = [];
  if (Array.isArray(item.summary_text)) {
    for (const s of item.summary_text) {
      if (typeof s === "string" && s.trim()) parts.push(s.trim());
    }
  }
  if (Array.isArray(item.summary)) {
    for (const s of item.summary) {
      if (typeof s === "string" && s.trim()) parts.push(s.trim());
      else if (s && typeof s === "object") {
        const txt = (s as Record<string, unknown>).text;
        if (typeof txt === "string" && txt.trim()) parts.push(txt.trim());
      }
    }
  }
  if (Array.isArray(item.raw_content)) {
    for (const s of item.raw_content) {
      if (typeof s === "string" && s.trim()) parts.push(s.trim());
    }
  }
  return Array.from(new Set(parts)).join("\n\n");
}

function extractCodexQuestionPromptsFromArgs(rawArgs: unknown): QuestionPromptItem[] {
  let obj: unknown = rawArgs;
  if (typeof obj === "string") {
    const trimmed = obj.trim();
    if (!trimmed) return [];
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  const rawQuestions = Array.isArray(obj)
    ? obj
    : obj && typeof obj === "object"
      ? Array.isArray((obj as Record<string, unknown>).questions)
        ? ((obj as Record<string, unknown>).questions as unknown[])
        : [obj]
      : [];

  const prompts: QuestionPromptItem[] = [];
  for (const item of rawQuestions) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawHeader =
      typeof rec.header === "string" && rec.header.trim()
        ? rec.header.trim()
        : typeof rec.title === "string" && rec.title.trim()
          ? rec.title.trim()
          : typeof rec.label === "string" && rec.label.trim()
            ? rec.label.trim()
            : "";
    const rawQuestion = typeof rec.question === "string" ? rec.question.trim() : "";
    const question = rawQuestion || rawHeader;
    const header =
      rawHeader && rawQuestion && rawHeader !== rawQuestion
        ? rawHeader
        : undefined;
    const rawOpts = Array.isArray(rec.options) ? rec.options : [];
    const options = rawOpts
      .map((opt) => {
        if (typeof opt === "string") return opt.trim();
        if (opt && typeof opt === "object") {
          const label = (opt as Record<string, unknown>).label;
          if (typeof label === "string") return label.trim();
        }
        return String(opt ?? "").trim();
      })
      .filter(Boolean);
    if (question && options.length > 0) {
      prompts.push({
        ...(header ? { header } : {}),
        question,
        options,
      });
    }
  }
  return prompts;
}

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
