import { parseValidIso } from "../../shared/markdown-export";
import { stripVerbatimPrefix, truncateText } from "../../shared/text-utils";
import type {
  MessageAttachment,
  QuestionPromptItem,
  QuestionReplyItem,
  ThreadKind,
  ToolCallFileChange,
  ToolCallStep,
  UserAnnotationItem,
} from "../../shared/types";
import { cleanCodexUserMessage } from "../lib/message-cleaner";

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

export function safeJsonParse(line: string): Record<string, unknown> | null {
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

export function parseDurationMs(raw: unknown): number | undefined {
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

export function normalizeCommandTitleAndInput(rawCmd: unknown): {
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

export function parseFileChanges(rawChanges: unknown): ToolCallFileChange[] {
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

export function stringifyCompact(value: unknown): string | undefined {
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

export function formatBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

export function parseItemCompletedToToolStep(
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

export function extractUserContentAndAttachments(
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
export function hasUserContent(user: ReturnType<typeof extractUserContentAndAttachments>): boolean {
  return !!user.text || user.attachments.length > 0 || user.questionReplies.length > 0 || user.annotations.length > 0;
}

export function extractAgentTextFromContent(content: unknown): string {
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

export function extractReasoningText(item: Record<string, unknown>): string {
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

export function extractCodexQuestionPromptsFromArgs(rawArgs: unknown): QuestionPromptItem[] {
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
