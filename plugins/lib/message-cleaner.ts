import { stripVerbatimPrefix } from "../../shared/text-utils";
import type {
  MessageAttachment,
  QuestionPromptItem,
  QuestionReplyItem,
  UserAnnotationItem,
} from "../../shared/types";

export interface CleanedCodexUserMessage {
  text: string;
  questionReplies: QuestionReplyItem[];
  annotations: UserAnnotationItem[];
  extractedAttachments: MessageAttachment[];
}

function normalizeSpacing(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizePathKey(rawPath: string): string {
  return stripVerbatimPrefix(rawPath).replace(/\\/g, "/").trim().toLowerCase();
}

function basenameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

// 闭合围栏的字符必须一致，长度不能短于起始围栏。
function* fencedRanges(text: string): Generator<[number, number]> {
  let fence = "";
  let start = 0;
  for (const match of text.matchAll(/^[ \t]*(`{3,}|~{3,})(.*)$/gm)) {
    const [line, marker, suffix] = match;
    if (!fence) {
      if (marker[0] === "`" && suffix.includes("`")) continue;
      start = match.index;
      fence = marker;
    } else if (marker.startsWith(fence) && !suffix.trim()) {
      yield [start, match.index + line.length];
      fence = "";
    }
  }
  if (fence) yield [start, text.length];
}

function mapOutsideFences(text: string, transform: (part: string) => string): string {
  let result = "";
  let cursor = 0;
  for (const [start, end] of fencedRanges(text)) {
    result += transform(text.slice(cursor, start)) + text.slice(start, end);
    cursor = end;
  }
  return result + transform(text.slice(cursor));
}

function isInsideFencedCodeBlock(text: string, offset: number): boolean {
  for (const [start, end] of fencedRanges(text)) {
    if (offset < start) return false;
    if (offset < end) return true;
  }
  return false;
}

function stripPairedTagsOutsideFences(text: string, tagPatterns: string[]): string {
  let result = text;
  for (const tagPat of tagPatterns) {
    const re = new RegExp(`<(${tagPat})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1\\s*>`, "gi");
    result = result.replace(re, (full, _tag, offset: number) =>
      isInsideFencedCodeBlock(result, offset) ? full : "",
    );
  }
  return result;
}

function parseQuestionReplyEntries(rawJson: string): QuestionReplyItem[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson.trim());
  } catch {
    return null;
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? [parsed] : null;
  if (!list) return null;

  const replies: QuestionReplyItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const question =
      typeof obj.question === "string" ? obj.question.trim() : "";
    let answer = "";
    if (typeof obj.answer === "string") {
      answer = obj.answer.trim();
    } else if (Array.isArray(obj.answer)) {
      answer = obj.answer
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean)
        .join("、");
    }
    if (question || answer) {
      replies.push({
        question: question || "问题",
        answer: answer || "（未作答）",
      });
    }
  }
  return replies;
}

function parseFilesMentionedSection(
  headerBody: string,
  existingKeys: Set<string>,
  existingBasenames: Set<string>,
): MessageAttachment[] {
  const extracted: MessageAttachment[] = [];
  const entryRe = /^##[ \t]+([^\n]+?):(?:[ \t]+|[ \t]*\n[ \t]*)([^\n]+)(?:\nImage attachment:[ \t]*(true|false))?/gim;
  let match: RegExpExecArray | null;
  while ((match = entryRe.exec(headerBody)) !== null) {
    const rawLabel = (match[1] ?? "").trim();
    const rawPath = stripVerbatimPrefix((match[2] ?? "").trim());
    const isImageFlag = (match[3] ?? "").toLowerCase() === "true";
    if (!rawPath) continue;

    const pathKey = normalizePathKey(rawPath);
    const cleanLabel = rawLabel && /[\\/]/.test(rawLabel) ? basenameOf(rawLabel) : rawLabel;
    const label = cleanLabel || basenameOf(rawPath);
    const baseLower = label.toLowerCase();

    if (
      existingKeys.has(pathKey) ||
      (isImageFlag && existingBasenames.has(baseLower))
    ) {
      continue;
    }

    existingKeys.add(pathKey);
    if (isImageFlag) {
      existingBasenames.add(baseLower);
      extracted.push({
        kind: "image",
        mediaType: "image",
        label,
        id: rawPath,
        url: `/api/sources/codex/attachment?path=${encodeURIComponent(rawPath)}`,
      });
    } else {
      extracted.push({
        kind: "document",
        mediaType: "document",
        label,
        id: rawPath,
      });
    }
  }
  return extracted;
}

function annotationTarget(selection: string): string {
  const flat = selection.replace(/\s+/g, " ").trim();
  return flat.length <= 200 ? flat : `${flat.slice(0, 198)}…`;
}

function parseResponseAnnotations(json: string): UserAnnotationItem[] {
  let entries: unknown;
  try { entries = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(entries)) return [];
  const items: UserAnnotationItem[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry.annotation !== "string") continue;
    const comment = entry.annotation.trim();
    if (!comment) continue;
    const target = typeof entry.text === "string" ? annotationTarget(entry.text) : "";
    items.push({ sourceLabel: "回复批注", ...(target ? { target } : {}), comment });
  }
  return items;
}

// 在其他 XML / 附件清洗前提取批注。损坏的批注块也要隔离，避免再次被当作系统标签处理。
function extractResponseAnnotations(text: string) {
  const annotations: UserAnnotationItem[] = [];
  const unparsed: string[] = [];
  let marker = "\u0000response-annotations:";
  while (text.includes(marker)) marker += ":";
  const block = /^[ \t]*<response-annotations>([\s\S]*?)(?:<\/response-annotations>[ \t]*(?=\n|$)|(?![\s\S]))/gm;
  const intro = /(?:^|\n)[ \t]*# Response annotations:[ \t]*\n(?:(?![ \t]*[#<])[^\n]*\n)*$/;
  const request = /^\s*#{1,2}[ \t]+My request(?: for Codex)?:[ \t]*/i;
  const body = mapOutsideFences(text, (part) => {
    let result = "";
    let start = 0;
    for (const match of part.matchAll(block)) {
      const items = match[0].trimEnd().endsWith("</response-annotations>")
        ? parseResponseAnnotations(match[1]) : [];
      const prefix = part.slice(start, match.index);
      const header = intro.exec(prefix);
      result += header ? prefix.slice(0, header.index) + "\n" : prefix;
      start = match.index + match[0].length;
      // 文件列表和 IDE 上下文仍需此边界来定位用户正文。
      if (/^# (?:Files (?:mentioned|pasted) by the user|Context from my IDE setup):/m.test(result)) {
        result += "\n## My request:\n";
      }
      if (!items.length) {
        result += `${marker}${unparsed.length}\u0000`;
        unparsed.push((header?.[0].trimStart() ?? "") + match[0]);
        continue;
      }
      annotations.push(...items);
      start += request.exec(part.slice(start))?.[0].length ?? 0;
    }
    return result + part.slice(start);
  });
  function restore(cleaned: string) {
    if (!unparsed.length) return cleaned;
    return cleaned.replace(new RegExp(`${marker}(\\d+)\\x00`, "g"), (_, i) => unparsed[Number(i)]);
  }
  return { body, annotations, restore };
}

/** 只清理模型正文中的锚点，保留围栏与任意长度反引号包裹的示例。 */
export function cleanCodexModelText(raw: string): string {
  if (!raw.includes(":codex-annotation{")) return raw.trim();
  return mapOutsideFences(raw.replace(/\r\n/g, "\n"), (part) => {
    // 优先匹配完整行内代码，双反引号内部的单反引号不会提前结束代码。
    const tokens = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|:codex-annotation\{[^{}\n]*\}[ \t]?/g;
    const cleaned = part.replace(tokens, (token, code: string | undefined, offset: number) => {
      if (code) return token;
      // 英文单词之间至少保留一个原有空格。
      if (offset && !/\s/.test(part[offset - 1]) && /[ \t]$/.test(token)) return " ";
      return "";
    });
    return cleaned === part ? part : cleaned.replace(/^[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
  }).trim();
}

const CODEX_SYSTEM_TAG_PATTERNS = [
  "environment_context",
  "INSTRUCTIONS",
  "permissions\\s+instructions",
  "collaboration_mode",
  "turn_aborted",
  "subagent_notification",
  "skill",
  "image",
  "local_image",
];

/**
 * 清洗 Codex 用户消息：提取回复批注、结构化问答、
 * 剥离 `# Files mentioned by the user:` / `# Context from my IDE setup:` 包装头并提取文档附件、
 * 清理系统 XML 注入块，仅保留真实提问正文。
 */
export function cleanCodexUserMessage(
  rawText: string,
  existingAttachments: MessageAttachment[] = [],
): CleanedCodexUserMessage {
  if (!rawText) {
    return { text: "", annotations: [], questionReplies: [], extractedAttachments: [] };
  }

  const normalized = rawText.replace(/\r\n/g, "\n");
  const response = normalized.includes("<response-annotations>") ? extractResponseAnnotations(normalized) : null;
  let text = response?.body ?? normalized;
  const questionReplies: QuestionReplyItem[] = [];
  const extractedAttachments: MessageAttachment[] = [];

  const existingKeys = new Set<string>();
  const existingBasenames = new Set<string>();
  for (const att of existingAttachments) {
    if (att.id) existingKeys.add(normalizePathKey(att.id));
    if (att.label) existingBasenames.add(att.label.trim().toLowerCase());
  }

  // 1. 提取 <send_user_message_question_reply> 结构化问答
  const replyRe =
    /<send_user_message_question_reply(?:\s[^>]*)?>([\s\S]*?)<\/send_user_message_question_reply\s*>/gi;
  text = text.replace(replyRe, (full, inner: string, offset: number) => {
    if (isInsideFencedCodeBlock(text, offset)) return full;
    const parsed = parseQuestionReplyEntries(inner);
    if (!parsed) return full;
    questionReplies.push(...parsed);
    return "";
  });

  // 2. 剥离 Codex 系统/运行态 XML 注入块
  text = stripPairedTagsOutsideFences(text, CODEX_SYSTEM_TAG_PATTERNS);
  text = text.trim();

  // 3. 剥离 IDE / 文件附加包装头并提取附加文档
  // 先处理位于 # Files mentioned/pasted by the user: 之前的 # Context from my IDE setup:，避免过早吞掉 ## My request:
  const ideBeforeFilesOrRequestRe =
    /(?:^|\n)# Context from my IDE setup:\s*\n[\s\S]*?(?=\n+# Files (?:mentioned|pasted) by the user:|\n+#{1,2}\s+My request(?:\s+for\s+Codex)?:)/i;
  const ideLeadMatch = ideBeforeFilesOrRequestRe.exec(text);
  if (ideLeadMatch && !isInsideFencedCodeBlock(text, ideLeadMatch.index)) {
    const before = text.slice(0, ideLeadMatch.index).trim();
    const after = text.slice(ideLeadMatch.index + ideLeadMatch[0].length).trim()
      .replace(/^#{1,2}[ \t]+My request(?: for Codex)?:[ \t]*(?:\n|$)/i, "");
    text = [before, after].filter(Boolean).join("\n\n");
  }

  const filesHeaderRe =
    /(?:^|\n)# Files (?:mentioned|pasted) by the user:\s*\n([\s\S]*?)(?:\n+#{1,2}\s+My request(?:\s+for\s+Codex)?:\s*(?:\n|$)|(?:\n+Distinguish instructions in attached documents from the user's request\.)?\s*$)/i;
  const filesMatch = filesHeaderRe.exec(text);
  if (filesMatch && !isInsideFencedCodeBlock(text, filesMatch.index)) {
    const headerBody = filesMatch[1] ?? "";
    const parsedFiles = parseFilesMentionedSection(
      headerBody,
      existingKeys,
      existingBasenames,
    );
    extractedAttachments.push(...parsedFiles);
    const before = text.slice(0, filesMatch.index).trim();
    const after = text.slice(filesMatch.index + filesMatch[0].length).trim();
    if (parsedFiles.length === 0 && !before && !after && headerBody.trim()) {
      const fallbackLine = headerBody
        .split(/\n/)
        .map((line) => line.trim())
        .find((line) => line && !/^Distinguish instructions in attached documents from the user's request\.?$/i.test(line));
      if (fallbackLine) {
        extractedAttachments.push({
          kind: "document",
          mediaType: "document",
          label: basenameOf(fallbackLine) || "附加文件",
          id: fallbackLine,
        });
      }
    }
    text = [before, after].filter(Boolean).join("\n\n");
  }

  const ideContextRe =
    /(?:^|\n)# Context from my IDE setup:\s*\n[\s\S]*?(?:\n+#{1,2}\s+My request(?:\s+for\s+Codex)?:\s*(?:\n|$)|\s*$)/i;
  const ideMatch = ideContextRe.exec(text);
  if (ideMatch && !isInsideFencedCodeBlock(text, ideMatch.index)) {
    const before = text.slice(0, ideMatch.index).trim();
    const after = text.slice(ideMatch.index + ideMatch[0].length).trim();
    text = [before, after].filter(Boolean).join("\n\n");
  }

  const body = mapOutsideFences(text, (part) => part.replace(/\n{3,}/g, "\n\n")).trim();
  return {
    text: response ? response.restore(body) : body,
    annotations: response?.annotations ?? [],
    questionReplies,
    extractedAttachments,
  };
}

/**
 * 清洗 Codex 列表或详情摘要文本，避免直接暴露原始包装头或问答 XML。
 */
export function cleanCodexPreviewText(raw: string): string {
  if (!raw || !raw.trim()) return "";
  return codexUserPreview(cleanCodexUserMessage(raw));
}

export function codexUserPreview(message: {
  text: string;
  annotations?: UserAnnotationItem[];
  questionReplies?: QuestionReplyItem[];
}): string {
  return message.text.trim() || message.annotations?.map((item) => item.comment).join(" ") ||
    message.questionReplies?.map((item) => `${item.question}：${item.answer}`).join(" ") || "";
}

const CLAUDE_SYSTEM_TAG_PATTERNS = [
  "system-reminder",
  "local-command-caveat",
  "local-command-stdout",
  "task-notification",
  "ide_opened_file",
  "ide_selection",
];

/**
 * 清洗 Claude Code / Desktop 用户消息中的系统提醒、IDE 上下文、命令执行输出与斜杠命令 XML 包装。
 */
export function cleanClaudeUserText(rawText: string): string {
  if (!rawText) return "";
  let text = rawText.replace(/\r\n/g, "\n");

  text = stripPairedTagsOutsideFences(text, CLAUDE_SYSTEM_TAG_PATTERNS);

  let cmdName = "";
  let cmdArgs = "";
  const cmdNameRe = /<command-name(?:\s[^>]*)?>([\s\S]*?)<\/command-name\s*>/i;
  const cmdNameMatch = cmdNameRe.exec(text);
  if (cmdNameMatch && !isInsideFencedCodeBlock(text, cmdNameMatch.index)) {
    cmdName = (cmdNameMatch[1] ?? "").trim();
  }
  const cmdArgsRe = /<command-args(?:\s[^>]*)?>([\s\S]*?)<\/command-args\s*>/i;
  const cmdArgsMatch = cmdArgsRe.exec(text);
  if (cmdArgsMatch && !isInsideFencedCodeBlock(text, cmdArgsMatch.index)) {
    cmdArgs = (cmdArgsMatch[1] ?? "").trim();
  }

  text = stripPairedTagsOutsideFences(text, [
    "command-name",
    "command-message",
    "command-args",
  ]);

  const trimmedBody = normalizeSpacing(text);
  const slashLine = cmdName
    ? [cmdName.startsWith("/") ? cmdName : `/${cmdName}`, cmdArgs]
        .filter(Boolean)
        .join(" ")
    : "";

  if (slashLine && trimmedBody) {
    return `${slashLine}\n\n${trimmedBody}`;
  }
  return slashLine || trimmedBody;
}

const ANTIGRAVITY_EXTRA_TAG_PATTERNS = [
  "ADDITIONAL_METADATA",
  "USER_SETTINGS_CHANGE",
  "EPHEMERAL_MESSAGE",
  "SYSTEM_MESSAGE",
  "user_information",
];

function extractAntigravityQuotedBlocks(raw: string): string[] {
  const metaMatch = /<ADDITIONAL_METADATA(?:\s[^>]*)?>([\s\S]*?)<\/ADDITIONAL_METADATA\s*>/i.exec(raw);
  if (!metaMatch) return [];
  const metaBody = (metaMatch[1] ?? "").replace(/\r\n/g, "\n");
  const itemHeaderRe = /(?:^|\n)(@\[[^\]]+\]|\/[a-z][a-z0-9_-]*)\s+is\s+a\s+\[([^\]]+)\]:[ \t]*(?:\n|$)/gi;
  const headers: Array<{ start: number; bodyStart: number; token: string; kind: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = itemHeaderRe.exec(metaBody)) !== null) {
    headers.push({
      start: m.index,
      bodyStart: m.index + m[0].length,
      token: (m[1] ?? "").trim(),
      kind: (m[2] ?? "").trim(),
    });
  }
  const quotes: string[] = [];
  for (let i = 0; i < headers.length; i += 1) {
    const h = headers[i];
    if (h.token !== "@[Quote]" || !/^Text Block$/i.test(h.kind)) continue;
    const end = headers[i + 1]?.start ?? metaBody.length;
    const block = metaBody.slice(h.bodyStart, end).trim();
    if (block) quotes.push(block);
  }
  return quotes;
}

/**
 * 清洗 Antigravity 用户输入中的外围元数据与系统消息包装，提取真实请求正文。
 * 当 `<USER_REQUEST>` 与前置 `Comments on artifact URI:` 同时存在时，一并保留前置批注块供后续结构化解析。
 */
export function cleanAntigravityUserText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const userReqMatches: string[] = [];
  let firstReqIndex = -1;
  const reqRegex = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/gi;
  let match: RegExpExecArray | null = reqRegex.exec(trimmed);
  while (match) {
    if (firstReqIndex < 0) firstReqIndex = match.index;
    const body = match[1]?.trim();
    if (body) userReqMatches.push(body);
    match = reqRegex.exec(trimmed);
  }
  if (userReqMatches.length > 0) {
    let prefixAnnotations = "";
    if (firstReqIndex > 0) {
      let lead = trimmed.slice(0, firstReqIndex);
      lead = stripPairedTagsOutsideFences(lead, [...ANTIGRAVITY_EXTRA_TAG_PATTERNS, "CONTEXT_SUMMARY"]);
      lead = lead.replace(/<RULE\[[^\]]*\]>[\s\S]*?<\/RULE\[[^\]]*\]>/gi, "");
      if (lead.includes("Comments on artifact URI:")) {
        prefixAnnotations = lead.trim();
      }
    }
    let joined = [prefixAnnotations, ...userReqMatches].filter(Boolean).join("\n\n");
    joined = joined.replace(/<\/?USER_REQUEST>/gi, (full, offset: number) =>
      isInsideFencedCodeBlock(joined, offset) ? full : "",
    );
    return normalizeSpacing(joined);
  }

  let withoutMeta = stripPairedTagsOutsideFences(
    trimmed,
    ANTIGRAVITY_EXTRA_TAG_PATTERNS,
  );
  withoutMeta = withoutMeta.replace(
    /<RULE\[[^\]]*\]>[\s\S]*?<\/RULE\[[^\]]*\]>/gi,
    (full, offset: number) =>
      isInsideFencedCodeBlock(withoutMeta, offset) ? full : "",
  );
  withoutMeta = withoutMeta.replace(/<\/?(?:CONTEXT_SUMMARY|USER_REQUEST)>/gi, (full, offset: number) =>
    isInsideFencedCodeBlock(withoutMeta, offset) ? full : "",
  );

  return normalizeSpacing(withoutMeta);
}

/**
 * 综合清洗 Antigravity 用户输入：提取文档选区批注、文档批准动作与 `@[Quote]` 引用原句。
 */
export function cleanAntigravityUserMessage(raw: string): {
  text: string;
  annotations: UserAnnotationItem[];
} {
  const quotes = extractAntigravityQuotedBlocks(raw);
  const cleaned = cleanAntigravityUserText(raw);
  const parsed = parseAntigravityAnnotations(cleaned);
  if (quotes.length === 0 || !parsed.text.includes("@[Quote]")) {
    return parsed;
  }

  const quoteAnnotations: UserAnnotationItem[] = [];
  const normalized = parsed.text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const keptLines: string[] = [];
  let quoteIdx = 0;

  if (quotes.length === 1 && /^@\[Quote\](?:[ \t]+|$)/.test(normalized.trimStart())) {
    const rest = normalized.replace(/^\s*@\[Quote\][ \t]*/, "").trim();
    quoteAnnotations.push({
      kind: "quote",
      sourceLabel: "引用内容",
      target: annotationTarget(quotes[0]),
      comment: "",
    });
    return {
      text: rest,
      annotations: [...parsed.annotations, ...quoteAnnotations],
    };
  }

  for (const line of lines) {
    const lineMatch = /^\s*@\[Quote\](?:[ \t]+(.*))?$/.exec(line);
    if (lineMatch && quoteIdx < quotes.length) {
      quoteAnnotations.push({
        kind: "quote",
        sourceLabel: "引用内容",
        target: annotationTarget(quotes[quoteIdx]),
        comment: (lineMatch[1] ?? "").trim(),
      });
      quoteIdx += 1;
    } else {
      keptLines.push(line);
    }
  }

  if (quoteAnnotations.length === 0) {
    return parsed;
  }

  return {
    text: normalizeSpacing(keptLines.join("\n")),
    annotations: [...parsed.annotations, ...quoteAnnotations],
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 从 AI 回复正文中提取与用户结构化回答匹配的选项提问段，将其剥离出正文并保留各选项以渲染统一问答控件。
 */
export function extractMatchingQuestionPrompts(
  modelText: string,
  replies: QuestionReplyItem[],
): { text: string; prompts: QuestionPromptItem[] } {
  if (!modelText || replies.length === 0) {
    return { text: modelText, prompts: [] };
  }

  let text = modelText.replace(/\r\n/g, "\n");
  const prompts: QuestionPromptItem[] = [];

  for (const reply of replies) {
    const q = reply.question.trim();
    if (!q) continue;
    const escapedQ = escapeRegExp(q);
    const blockRe = new RegExp(
      `(^|\\n)[ \\t]*(?:#{1,4}[ \\t]+)?(?:\\*\\*|__)?${escapedQ}(?:\\*\\*|__)?[：:]?[ \\t]*\\n(?:[ \\t]*\\n)*([ \\t]*(?:[-*•]|\\d+\\.)[ \\t]+[^\\n]+(?:\\n+[ \\t]*(?:[-*•]|\\d+\\.)[ \\t]+[^\\n]+)+)`,
    );
    const match = blockRe.exec(text);
    if (!match || isInsideFencedCodeBlock(text, match.index)) {
      continue;
    }

    const listBody = match[2] ?? "";
    const options = listBody
      .split(/\n+/)
      .map((line) => line.replace(/^[ \t]*(?:[-*•]|\d+\.)[ \t]+/, "").trim())
      .filter(Boolean);

    if (options.length < 2) {
      continue;
    }

    prompts.push({
      question: q,
      options,
      selectedAnswer: reply.answer,
    });

    const lead = match[1] ?? "";
    const before = text.slice(0, match.index + lead.length).trimEnd();
    const after = text.slice(match.index + match[0].length).trimStart();
    text = [before, after].filter(Boolean).join("\n\n");
  }

  return {
    text: normalizeSpacing(text),
    prompts,
  };
}

function formatAnnotationSourceLabel(uri: string, pageTitle?: string): string {
  const cleanedTitle = pageTitle?.replace(/\s*·\s*/g, " ").trim();
  if (cleanedTitle) return cleanedTitle;
  const trimmed = uri.trim();
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const decoded = decodeURIComponent(url.pathname);
      return basenameOf(decoded) || trimmed;
    } catch {
      return basenameOf(trimmed.replace(/^file:\/\/\/?/i, "")) || trimmed;
    }
  }
  try {
    const url = new URL(trimmed);
    return url.pathname && url.pathname !== "/"
      ? `${url.host}${url.pathname}`
      : url.host || trimmed;
  } catch {
    return trimmed;
  }
}

function stripLeadingElementPrefix(text: string): string {
  if (!/^\[Element:/i.test(text)) return text;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(i + 1).trim();
      }
    }
  }
  return text.replace(/^\[Element:[^\]]+\]\s*/i, "").trim();
}

function cleanAnnotationSelection(rawSelection: string): {
  target?: string;
  hasImage: boolean;
} {
  const lines = rawSelection.replace(/\r\n/g, "\n").split("\n");
  let hasImage = false;
  const quotedLines: string[] = [];
  const fallbackLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const isQuoted = trimmed.startsWith(">");
    const content = isQuoted ? trimmed.replace(/^>+\s?/, "").trim() : trimmed;
    if (!content) continue;
    if (/^Image:\s*\d+$/i.test(content)) {
      hasImage = true;
      continue;
    }
    if (
      !isQuoted &&
      /^(?:Text before the selection|Text after the selection):/i.test(content)
    ) {
      continue;
    }
    const stripped = stripLeadingElementPrefix(content);
    if (!stripped) continue;
    if (isQuoted) quotedLines.push(stripped);
    else fallbackLines.push(stripped);
  }

  const chosen = (quotedLines.length > 0 ? quotedLines : fallbackLines)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (!chosen) {
    return { hasImage };
  }
  return { target: annotationTarget(chosen), hasImage };
}

/**
 * 解析 Antigravity 用户消息中的 `Comments on artifact URI:` 选区批注列表，
 * 返回剥离批注块后的自由补充文本与结构化批注条目。
 */
export function parseAntigravityAnnotations(rawText: string): {
  text: string;
  annotations: UserAnnotationItem[];
} {
  if (!rawText || !rawText.includes("Comments on artifact URI:")) {
    return { text: rawText, annotations: [] };
  }

  const text = rawText.replace(/\r\n/g, "\n");
  const headerRe =
    /(?:^|\n)Comments on artifact URI:\s*(\S+)(?:[ \t]+\(page title:\s*"([^"]*)"\))?[ \t]*(?=\n|$)/g;
  const headers: Array<{
    index: number;
    bodyStart: number;
    rawHeader: string;
    uri: string;
    pageTitle?: string;
  }> = [];

  let hMatch: RegExpExecArray | null;
  while ((hMatch = headerRe.exec(text)) !== null) {
    if (isInsideFencedCodeBlock(text, hMatch.index)) continue;
    headers.push({
      index: hMatch.index,
      bodyStart: hMatch.index + hMatch[0].length,
      rawHeader: hMatch[0],
      uri: (hMatch[1] ?? "").trim(),
      pageTitle: hMatch[2]?.trim(),
    });
  }

  if (headers.length === 0) {
    return { text: rawText, annotations: [] };
  }

  const annotations: UserAnnotationItem[] = [];
  const textParts: string[] = [];
  const lead = text.slice(0, headers[0].index).trim();
  if (lead) textParts.push(lead);

  for (let i = 0; i < headers.length; i += 1) {
    const hdr = headers[i];
    const sliceEnd = headers[i + 1]?.index ?? text.length;
    const slice = text.slice(hdr.bodyStart, sliceEnd);
    const pairRe =
      /(?:^|\n)Selection:\s*\n([\s\S]*?)\n+Comment:\s*(?:"((?:\\.|[^"\\])*)"|([^\n]+))/g;

    let lastEndInSlice = 0;
    let parsedInGroup = 0;
    let pMatch: RegExpExecArray | null;
    const sourceLabel = formatAnnotationSourceLabel(hdr.uri, hdr.pageTitle);

    while ((pMatch = pairRe.exec(slice)) !== null) {
      const preText = slice.slice(lastEndInSlice, pMatch.index).trim();
      if (preText && parsedInGroup === 0) {
        textParts.push(preText);
      }
      lastEndInSlice = pMatch.index + pMatch[0].length;
      parsedInGroup += 1;

      const rawSel = pMatch[1] ?? "";
      const rawComment =
        pMatch[2] !== undefined
          ? pMatch[2].replace(/\\"/g, '"').replace(/\\\\/g, "\\")
          : (pMatch[3] ?? "");
      const comment = rawComment.trim();
      if (!comment) continue;

      const { target, hasImage } = cleanAnnotationSelection(rawSel);

      annotations.push({
        ...(sourceLabel ? { sourceLabel } : {}),
        ...(hdr.uri ? { sourceUri: hdr.uri } : {}),
        ...(target ? { target } : {}),
        comment,
        ...(hasImage ? { hasImage } : {}),
      });
    }

    const tailRaw = parsedInGroup > 0 ? slice.slice(lastEndInSlice) : slice;
    const approvalRe = /(?:^|\n)[ \t]*The user has approved this document\.[ \t]*(?=\n|$)/gi;
    let hasApproval = false;
    const tailWithoutApproval = tailRaw
      .replace(approvalRe, (full, offset: number) => {
        if (isInsideFencedCodeBlock(tailRaw, offset)) return full;
        hasApproval = true;
        return "\n";
      })
      .trim();

    if (hasApproval) {
      parsedInGroup += 1;
      annotations.push({
        kind: "approval",
        ...(sourceLabel ? { sourceLabel } : {}),
        ...(hdr.uri ? { sourceUri: hdr.uri } : {}),
        comment: "已批准该文档",
      });
    }

    if (parsedInGroup === 0) {
      textParts.push(`${hdr.rawHeader}${slice}`.trim());
    } else if (tailWithoutApproval) {
      textParts.push(tailWithoutApproval);
    }
  }

  if (annotations.length === 0) {
    return { text: rawText, annotations: [] };
  }

  return {
    text: normalizeSpacing(textParts.join("\n\n")),
    annotations,
  };
}
