import {
  extractThoughtSteps,
  normalizeMeta,
  parseValidIso,
} from "../../shared/markdown-export";
import type {
  ChatMessage,
  ConversationDetail,
  ConversationMeta,
  ConversationStats,
  EnvironmentInfoItem,
  GroundingInfo,
  GroundingSource,
  MessageAttachment,
  ThoughtBlock,
} from "../../shared/types";

export interface AiStudioSafetySetting {
  category: string;
  threshold: string;
}

export interface AiStudioRunSettings {
  model?: string;
  temperature?: number;
  topP?: number;
  topK?: number;
  maxOutputTokens?: number;
  thinkingBudget?: number;
  thinkingLevel?: string;
  responseMimeType?: string;
  enableCodeExecution?: boolean;
  enableSearchAsATool?: boolean;
  enableBrowseAsATool?: boolean;
  enableAutoFunctionResponse?: boolean;
  enableGoogleMaps?: boolean;
  enableImageSearch?: boolean;
  mediaResolution?: string;
  environmentMode?: string;
  outputResolution?: string;
  safetySettings?: AiStudioSafetySetting[];
  [key: string]: unknown;
}

export interface AiStudioRawChunkPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  [key: string]: unknown;
}

export interface AiStudioRawGrounding {
  corroborationSegments?: Array<{
    index?: number;
    uri?: string;
    footnoteNumber?: number;
  }>;
  webSearchQueries?: string[];
  groundingSources?: Array<{
    referenceNumber?: number;
    uri?: string;
    title?: string;
  }>;
}

export interface AiStudioRawChunk {
  text?: string;
  role?: string;
  tokenCount?: number;
  createTime?: string;
  isThought?: boolean;
  thinkingBudget?: number;
  thoughtSignatures?: string[];
  parts?: AiStudioRawChunkPart[];
  finishReason?: string;
  errorMessage?: string;
  safetyRatings?: Array<{ category?: string; probability?: string }>;
  grounding?: AiStudioRawGrounding;
  driveImage?: {
    id?: string;
    [key: string]: unknown;
  };
  driveDocument?: {
    id?: string;
    [key: string]: unknown;
  };
  inlineImage?: {
    data?: string;
    mimeType?: string;
    displayName?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface RawAiStudioFile {
  runSettings?: AiStudioRunSettings;
  systemInstruction?: {
    text?: string;
    parts?: Array<{ text?: string }>;
    [key: string]: unknown;
  };
  citations?: Array<{ uri?: string; [key: string]: unknown }>;
  chunkedPrompt?: {
    chunks?: AiStudioRawChunk[];
    pendingInputs?: Array<{ text?: string; role?: string }>;
  };
}

const KNOWN_CHUNK_KEYS = new Set([
  "role",
  "text",
  "parts",
  "tokenCount",
  "createTime",
  "finishReason",
  "isThought",
  "thinkingBudget",
  "thoughtSignatures",
  "grounding",
  "safetyRatings",
  "errorMessage",
  "driveImage",
  "driveDocument",
  "inlineImage",
]);

const SAFE_IMAGE_MIME_RE = /^image\/(png|jpeg|jpg|webp|gif|bmp|avif)$/i;

/**
 * 将本地文件名无损编码为 URL 安全的 Base64url 对话 ID。
 */
export function encodeConversationId(filename: string): string {
  const bytes = new TextEncoder().encode(filename);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * 解码 Base64url 对话 ID 为原始文件名。
 */
export function decodeConversationId(id: string): string | null {
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  try {
    const padded =
      id.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (id.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 规范化 AI Studio 导出文件名中的下划线标记。
 */
export function formatConversationTitle(filename: string): string {
  const base = filename.replace(/\.json$/i, "").trim();
  if (!base) return "未命名对话";
  let formatted = base.replace(/^_([^_]+)_/, "「$1」");
  formatted = formatted.replace(/([A-Za-z0-9\u4e00-\u9fa5])_\s+/g, "$1: ");
  return formatted;
}

/**
 * 格式化 AI Studio 模型标识用于 UI 展示。
 */
export function formatModelLabel(model?: string): string {
  if (!model) return "Gemini";
  const cleaned = model.replace(/^models\//i, "").trim();
  if (cleaned === "gemini-2.5-pro") return "Gemini 2.5 Pro";
  if (cleaned === "gemini-2.5-flash") return "Gemini 2.5 Flash";
  if (cleaned === "gemini-flash-latest") return "Gemini Flash";
  if (cleaned === "gemini-pro-latest") return "Gemini Pro";
  return cleaned
    .split("-")
    .map((seg) =>
      seg === "pro" || seg === "flash" || seg === "gemini" || seg === "latest"
        ? seg.charAt(0).toUpperCase() + seg.slice(1)
        : seg,
    )
    .join(" ");
}

/**
 * 优先使用 `chunk.text`，仅在缺失时拼接 `chunk.parts[].text` 以避免流式导出重复。
 */
export function extractChunkText(chunk: AiStudioRawChunk): string {
  if (typeof chunk.text === "string" && chunk.text.length > 0) {
    return chunk.text;
  }
  if (Array.isArray(chunk.parts) && chunk.parts.length > 0) {
    return chunk.parts
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

function extractChunkAttachments(
  chunk: AiStudioRawChunk,
  text: string,
  errorMessage: string | undefined,
  tokenCount: number | undefined,
): MessageAttachment[] {
  const attachments: MessageAttachment[] = [];

  if (
    chunk.driveImage &&
    typeof chunk.driveImage === "object" &&
    typeof chunk.driveImage.id === "string" &&
    chunk.driveImage.id.trim()
  ) {
    const id = chunk.driveImage.id.trim();
    attachments.push({
      kind: "externalLink",
      mediaType: "image",
      label: "Google Drive 图片",
      id,
      url: `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`,
      tokenCount,
    });
  }

  if (
    chunk.driveDocument &&
    typeof chunk.driveDocument === "object" &&
    typeof chunk.driveDocument.id === "string" &&
    chunk.driveDocument.id.trim()
  ) {
    const id = chunk.driveDocument.id.trim();
    attachments.push({
      kind: "externalLink",
      mediaType: "document",
      label: "Google Drive 文档",
      id,
      url: `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`,
      tokenCount,
    });
  }

  if (
    chunk.inlineImage &&
    typeof chunk.inlineImage === "object" &&
    typeof chunk.inlineImage.data === "string" &&
    chunk.inlineImage.data.trim()
  ) {
    const rawMime =
      typeof chunk.inlineImage.mimeType === "string"
        ? chunk.inlineImage.mimeType.trim()
        : "";
    const mimeType = SAFE_IMAGE_MIME_RE.test(rawMime) ? rawMime : "image/png";
    const displayName =
      typeof chunk.inlineImage.displayName === "string" &&
      chunk.inlineImage.displayName.trim()
        ? chunk.inlineImage.displayName.trim()
        : "内嵌图片";
    attachments.push({
      kind: "image",
      mediaType: "image",
      label: displayName,
      mimeType,
      dataUrl: `data:${mimeType};base64,${chunk.inlineImage.data.trim()}`,
      tokenCount,
    });
  }

  if (!text && attachments.length === 0 && !errorMessage && !chunk.isThought) {
    const unknownKeys = Object.keys(chunk).filter(
      (k) => !KNOWN_CHUNK_KEYS.has(k),
    );
    for (const key of unknownKeys) {
      attachments.push({
        kind: "unsupported",
        label: `暂不支持的片段 (${key})`,
        tokenCount,
      });
    }
  }

  return attachments;
}

function parseGrounding(
  raw?: AiStudioRawChunk["grounding"],
): GroundingInfo | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const queries = Array.isArray(raw.webSearchQueries)
    ? Array.from(
        new Set(
          raw.webSearchQueries
            .map((q) => (typeof q === "string" ? q.trim() : ""))
            .filter(Boolean),
        ),
      )
    : [];

  const sourceMap = new Map<number, GroundingSource>();
  if (Array.isArray(raw.groundingSources)) {
    for (const item of raw.groundingSources) {
      if (!item || typeof item.uri !== "string" || !item.uri.trim()) continue;
      const refNum =
        typeof item.referenceNumber === "number"
          ? item.referenceNumber
          : sourceMap.size + 1;
      if (!sourceMap.has(refNum)) {
        sourceMap.set(refNum, {
          referenceNumber: refNum,
          title:
            typeof item.title === "string" && item.title.trim()
              ? item.title.trim()
              : "参考来源",
          uri: item.uri.trim(),
        });
      }
    }
  }
  const groundingSources = Array.from(sourceMap.values()).sort(
    (a, b) => a.referenceNumber - b.referenceNumber,
  );

  const corroborationSegments = Array.isArray(raw.corroborationSegments)
    ? raw.corroborationSegments
        .filter(
          (seg) =>
            seg &&
            typeof seg.index === "number" &&
            typeof seg.footnoteNumber === "number" &&
            typeof seg.uri === "string",
        )
        .map((seg) => ({
          index: seg.index as number,
          footnoteNumber: seg.footnoteNumber as number,
          uri: seg.uri as string,
        }))
    : [];

  if (
    queries.length === 0 &&
    groundingSources.length === 0 &&
    corroborationSegments.length === 0
  ) {
    return undefined;
  }

  return {
    webSearchQueries: queries,
    groundingSources,
    corroborationSegments,
  };
}

function extractSystemInstruction(raw: RawAiStudioFile): string {
  const sys = raw.systemInstruction;
  if (!sys || typeof sys !== "object") return "";
  if (typeof sys.text === "string" && sys.text.trim()) {
    return sys.text.trim();
  }
  if (Array.isArray(sys.parts)) {
    return sys.parts
      .map((p) => (typeof p?.text === "string" ? p.text : ""))
      .join("")
      .trim();
  }
  return "";
}

function extractCitations(raw: RawAiStudioFile): string[] {
  if (!Array.isArray(raw.citations)) return [];
  return Array.from(
    new Set(
      raw.citations
        .map((c) => (c && typeof c.uri === "string" ? c.uri.trim() : ""))
        .filter(Boolean),
    ),
  );
}

function buildPreview(messages: ChatMessage[]): string {
  const firstUser = messages.find((m) => m.role === "user" && m.text.trim());
  const fallback = messages.find((m) => m.text.trim());
  const source = (firstUser?.text || fallback?.text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (source) {
    return source.length <= 150 ? source : `${source.slice(0, 148)}…`;
  }
  const firstAttachmentMsg = messages.find(
    (m) => m.attachments && m.attachments.length > 0,
  );
  if (firstAttachmentMsg?.attachments?.length) {
    return `[包含 ${firstAttachmentMsg.attachments.length} 个附件]`;
  }
  return "";
}

function buildEnvironmentInfo(
  runSettings: AiStudioRunSettings,
  model: string,
  filename: string,
): EnvironmentInfoItem[] {
  const thinkingVal = runSettings.thinkingLevel
    ? runSettings.thinkingLevel
    : runSettings.thinkingBudget === -1
      ? "-1 (动态)"
      : String(runSettings.thinkingBudget ?? "-");

  return [
    {
      label: "末次保存模型 (runSettings.model)",
      value: model,
      mono: true,
    },
    {
      label: "Temperature / Top-P / Top-K",
      value: `${runSettings.temperature ?? "-"} / ${runSettings.topP ?? "-"} / ${runSettings.topK ?? "-"}`,
      mono: true,
    },
    {
      label: "Max Output Tokens",
      value: String(runSettings.maxOutputTokens ?? "-"),
      mono: true,
    },
    {
      label: "Thinking",
      value: thinkingVal,
      mono: true,
    },
    {
      label: "Google Search 联网",
      value: runSettings.enableSearchAsATool ? "已启用" : "未启用",
    },
    {
      label: "原始文件名",
      value: filename,
      mono: true,
    },
  ];
}

/**
 * 解析 Google AI Studio 导出的 JSON 文本为统一的通用对话 IR `ConversationDetail`。
 */
export function parseAiStudioJson(
  rawText: string,
  fileInfo: { filename: string; sizeBytes: number; updatedAt: string },
  meta?: Partial<ConversationMeta> | null,
): ConversationDetail | null {
  let parsed: RawAiStudioFile;
  try {
    parsed = JSON.parse(rawText) as RawAiStudioFile;
  } catch {
    return null;
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    !parsed.chunkedPrompt ||
    !Array.isArray(parsed.chunkedPrompt.chunks)
  ) {
    return null;
  }

  const chunks = parsed.chunkedPrompt.chunks;
  const messages: ChatMessage[] = [];
  let pendingThought: ThoughtBlock | undefined;
  let userTurn = 0;

  let userTokens = 0;
  let modelTokens = 0;
  let thoughtTokens = 0;
  let thoughtCount = 0;
  let groundingCount = 0;
  let attachmentCount = 0;
  let charCount = 0;
  let startedAt: string | undefined;
  let endedAt: string | undefined;

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    if (!chunk || typeof chunk !== "object") continue;

    const createTime = parseValidIso(chunk.createTime);
    if (createTime) {
      if (!startedAt || createTime < startedAt) startedAt = createTime;
      if (!endedAt || createTime > endedAt) endedAt = createTime;
    }

    const text = extractChunkText(chunk);
    const tokenCount =
      typeof chunk.tokenCount === "number" && Number.isFinite(chunk.tokenCount)
        ? chunk.tokenCount
        : undefined;
    const errorMessage =
      typeof chunk.errorMessage === "string" && chunk.errorMessage.trim()
        ? chunk.errorMessage.trim()
        : undefined;

    if (chunk.role === "model" && chunk.isThought) {
      const thoughtText = text.trim();
      if (thoughtText) {
        thoughtCount += 1;
        thoughtTokens += tokenCount ?? 0;
        pendingThought = {
          text: thoughtText,
          tokenCount: tokenCount ?? 0,
          thinkingBudget:
            typeof chunk.thinkingBudget === "number"
              ? chunk.thinkingBudget
              : undefined,
          createTime,
          steps: extractThoughtSteps(thoughtText),
        };
      }
      continue;
    }

    const attachments = extractChunkAttachments(
      chunk,
      text,
      errorMessage,
      tokenCount,
    );

    if (!text && attachments.length === 0 && !errorMessage) {
      continue;
    }

    const role: "user" | "model" = chunk.role === "user" ? "user" : "model";

    if (role === "user") {
      if (pendingThought) {
        messages.push({
          id: `msg-${messages.length + 1}`,
          turnNumber: Math.max(1, userTurn),
          role: "model",
          text: "",
          createTime: pendingThought.createTime,
          thought: pendingThought,
        });
        pendingThought = undefined;
      }

      attachmentCount += attachments.length;
      userTokens += tokenCount ?? 0;
      charCount += text.length;

      const prevMessage = messages[messages.length - 1];
      if (prevMessage && prevMessage.role === "user") {
        if (text) {
          prevMessage.text = prevMessage.text
            ? `${prevMessage.text}\n\n${text}`
            : text;
        }
        if (tokenCount !== undefined) {
          prevMessage.tokenCount = (prevMessage.tokenCount ?? 0) + tokenCount;
        }
        if (
          createTime &&
          (!prevMessage.createTime || createTime < prevMessage.createTime)
        ) {
          prevMessage.createTime = createTime;
        }
        if (attachments.length > 0) {
          if (!prevMessage.attachments) {
            prevMessage.attachments = [];
          }
          prevMessage.attachments.push(...attachments);
        }
      } else {
        userTurn += 1;
        const userMessage: ChatMessage = {
          id: `msg-${messages.length + 1}`,
          turnNumber: userTurn,
          role: "user",
          text,
          tokenCount,
          createTime,
        };
        if (attachments.length > 0) {
          userMessage.attachments = attachments;
        }
        messages.push(userMessage);
      }
    } else {
      const grounding = parseGrounding(chunk.grounding);
      if (grounding) groundingCount += 1;
      attachmentCount += attachments.length;
      modelTokens += tokenCount ?? 0;
      charCount += text.length;

      const modelMessage: ChatMessage = {
        id: `msg-${messages.length + 1}`,
        turnNumber: Math.max(1, userTurn),
        role: "model",
        text,
        tokenCount,
        createTime: createTime ?? pendingThought?.createTime,
        finishReason:
          typeof chunk.finishReason === "string"
            ? chunk.finishReason
            : undefined,
        errorMessage,
        thought: pendingThought,
        grounding,
      };
      if (attachments.length > 0) {
        modelMessage.attachments = attachments;
      }
      messages.push(modelMessage);
      pendingThought = undefined;
    }
  }

  if (pendingThought) {
    messages.push({
      id: `msg-${messages.length + 1}`,
      turnNumber: Math.max(1, userTurn),
      role: "model",
      text: "",
      createTime: pendingThought.createTime,
      thought: pendingThought,
    });
  }

  const runSettings: AiStudioRunSettings =
    parsed.runSettings && typeof parsed.runSettings === "object"
      ? parsed.runSettings
      : {};
  const model =
    typeof runSettings.model === "string" ? runSettings.model : "models/gemini";
  const systemInstruction = extractSystemInstruction(parsed);
  const citations = extractCitations(parsed);

  const pendingInputs = Array.isArray(parsed.chunkedPrompt.pendingInputs)
    ? parsed.chunkedPrompt.pendingInputs
        .filter(
          (item) => item && typeof item.text === "string" && item.text.trim(),
        )
        .map((item) => ({
          role: typeof item.role === "string" ? item.role : "user",
          text: item.text as string,
        }))
    : [];

  const userMessageCount = messages.filter((m) => m.role === "user").length;
  const modelMessageCount = messages.filter((m) => m.role === "model").length;

  const stats: ConversationStats = {
    turnCount: Math.max(userTurn, userMessageCount),
    userMessageCount,
    modelMessageCount,
    thoughtCount,
    groundingCount,
    attachmentCount,
    userTokens,
    modelTokens,
    thoughtTokens,
    totalTokens: userTokens + modelTokens + thoughtTokens,
    charCount,
  };

  return {
    id: encodeConversationId(fileInfo.filename),
    source: "aistudio",
    filename: fileInfo.filename,
    title: formatConversationTitle(fileInfo.filename),
    model,
    modelLabel: formatModelLabel(model),
    sizeBytes: fileInfo.sizeBytes,
    updatedAt: fileInfo.updatedAt,
    startedAt,
    endedAt,
    preview: buildPreview(messages),
    hasSystemInstruction: systemInstruction.length > 0,
    searchEnabled: Boolean(runSettings.enableSearchAsATool),
    stats,
    meta: normalizeMeta(meta),
    environmentInfo: buildEnvironmentInfo(runSettings, model, fileInfo.filename),
    systemInstruction,
    citations,
    pendingInputs,
    rawMeta: runSettings as Record<string, unknown>,
    messages,
  };
}
