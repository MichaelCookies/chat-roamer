import type { ContextMail, MailTargetProgress } from "./types";

/**
 * 识别由拉取口令或待命握手语自动生成的无意义原始会话标题。
 */
export function isBoilerplatePullTitle(title?: string): boolean {
  const raw = title?.trim() || "";
  if (!raw) return true;
  return (
    /(?:roamer_(?:standby|ask|read|search)|archive_(?:pull|wait_for|enqueue)_context)/i.test(raw) ||
    /^请调用\s+\S+\s+MCP/i.test(raw) ||
    /chat-roamer\s+MCP/i.test(raw)
  );
}

function pathBasename(input?: string): string {
  const raw = input?.trim().replace(/[\\/]+$/, "") || "";
  if (!raw) return "";
  const parts = raw.split(/[\\/]/);
  return parts[parts.length - 1] || raw;
}

/**
 * 清洗队列卡片与预览摘要中的裸 Markdown 标记和反斜杠转义，避免满屏星号和反引号干扰扫读。
 */
export function stripMarkdownForPreview(text: string): string {
  if (!text) return "";
  return text
    .replace(/```[\s\S]*?```/g, (block) =>
      block
        .replace(/^```[^\n]*\n?/, "")
        .replace(/```$/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$)/g, "$1$2")
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/gm, " ")
    .replace(/\s*\|\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 从单条任务内容提取干净的首行主标题，让发往同一对话的多条任务一眼可区分。
 */
export function extractMailHeadline(content: string, maxLength = 68): string {
  const lines = content
    .split(/\r?\n/)
    .map((line) => stripMarkdownForPreview(line))
    .filter(Boolean);
  const first = lines[0] || stripMarkdownForPreview(content) || "未命名任务";
  if (first.length <= maxLength) return first;
  return `${first.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * 提取除首行主标题外的其余正文摘要，避免多行或单段长消息在卡片主标题和摘要中重复渲染相同前缀。
 */
export function extractMailRestExcerpt(content: string, headlineMaxLength = 68): string {
  const lines = content
    .split(/\r?\n/)
    .map((line) => stripMarkdownForPreview(line))
    .filter(Boolean);
  if (lines.length === 0) return "";
  if (lines.length === 1) {
    if (lines[0].length <= headlineMaxLength) return "";
    const remainder = lines[0].slice(headlineMaxLength - 1).trimStart();
    return remainder ? `…${remainder}` : "";
  }
  return lines.slice(1).join(" ");
}

/**
 * 消除会话卡片/主从列表中“自动取首句作标题、下方摘要又把同一句原样复读一遍”的视觉冗余。
 */
export function deduplicatePreviewAgainstTitle(title: string, preview?: string): string {
  const cleanPreview = stripMarkdownForPreview(preview || "");
  if (!cleanPreview) return "";
  const cleanTitle = stripMarkdownForPreview(title || "")
    .replace(/(?:\.{2,}|…)+$/u, "")
    .trim();
  if (!cleanTitle) return cleanPreview;

  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[\s_.,，。!！?？:：;；、"'“”‘’()（）[\]【】\-—]+/gu, "");

  const normTitle = normalize(cleanTitle);
  const cleanPreviewHead = cleanPreview.replace(/(?:\.{2,}|…)+$/u, "").trim();
  const normPreviewHead = normalize(cleanPreviewHead);
  if (!normPreviewHead) return "";
  if (!normTitle) return cleanPreview;

  if (normPreviewHead === normTitle || normTitle.startsWith(normPreviewHead)) {
    return "";
  }

  if (normPreviewHead.startsWith(normTitle) && normTitle.length >= 6) {
    let matchedNorm = 0;
    let cutIdx = 0;
    while (cutIdx < cleanPreview.length && matchedNorm < normTitle.length) {
      const chNorm = normalize(cleanPreview[cutIdx]);
      if (chNorm) matchedNorm += chNorm.length;
      cutIdx += 1;
    }
    const tail = cleanPreview
      .slice(cutIdx)
      .replace(/^[\s.,，。!！?？:：;；、\-—…]+/u, "")
      .trim();
    if (normalize(tail.replace(/(?:\.{2,}|…)+$/u, "")).length <= 6) return "";
    return `…${tail}`;
  }

  return cleanPreview;
}

/**
 * 解析跨助手任务的目标对话标题：过滤原始 UUID 与口令型脏标题，优先展示工作区名或真实对话名。
 */
export function resolveMailTargetTitle(
  item: Pick<
    ContextMail,
    "targetSource" | "targetTitle" | "targetConversationId" | "targetCwd" | "targetProgress"
  >,
  getItems: (sourceId: string) => ReadonlyArray<{ id: string; title: string }>,
): string {
  const convId = item.targetConversationId?.trim() || "";
  const workspaceFallback =
    item.targetProgress?.workspaceName?.trim() || pathBasename(item.targetCwd);

  const candidates: string[] = [];
  if (item.targetProgress?.conversationTitle?.trim()) {
    candidates.push(item.targetProgress.conversationTitle.trim());
  }
  if (item.targetTitle?.trim()) {
    candidates.push(item.targetTitle.trim());
  }
  if (convId) {
    const matched = getItems(item.targetSource).find(
      (it) => it.id.toLowerCase() === convId.toLowerCase(),
    );
    if (matched?.title?.trim()) candidates.push(matched.title.trim());
  }

  for (const cand of candidates) {
    if (convId && cand.toLowerCase() === convId.toLowerCase()) continue;
    if (isBoilerplatePullTitle(cand)) continue;
    return stripMarkdownForPreview(cand);
  }

  if (workspaceFallback) return workspaceFallback;
  if (convId) return `对话 ${convId.slice(0, 8)}`;
  return item.targetSource;
}

export function formatClockTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}`;
  const mon = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${mon}-${day} ${hh}:${mm}`;
}

export function formatTargetProgressSummary(
  progress?: MailTargetProgress,
  options?: { forceRunning?: boolean },
): string {
  if (!progress && !options?.forceRunning) return "";
  const parts: string[] = [];
  const effectiveState =
    options?.forceRunning && (!progress?.activityState || progress.activityState === "idle")
      ? "writing"
      : progress?.activityState;
  if (effectiveState === "writing") {
    parts.push(options?.forceRunning ? "后台 CLI 执行中" : "对方正在回复");
  } else if (effectiveState === "waiting_tool") {
    parts.push("正在执行工具");
  } else if (effectiveState === "idle") {
    parts.push("当前空闲");
  }

  const activeTime = formatClockTime(progress?.updatedAt);
  if (activeTime) parts.push(`最近活跃 ${activeTime}`);

  if (typeof progress?.toolCallCount === "number" && progress.toolCallCount > 0) {
    parts.push(`共 ${progress.toolCallCount} 步`);
  } else if (typeof progress?.turnCount === "number" && progress.turnCount > 0) {
    parts.push(`共 ${progress.turnCount} 轮`);
  }
  return parts.join("  ");
}
