import type { ConversationDetail } from "../../shared/types";
import { formatDateTime } from "./format";
import { renderMarkdownHtml } from "./markdown";

type PdfMessage = ConversationDetail["messages"][number];

export interface PdfExportOptions {
  includeThoughts: boolean;
  includeGrounding: boolean;
  includeMetadata: boolean;
  sourceLabel?: string;
  baseHref?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderDocumentMarkdown(markdown: string): string {
  const html = renderMarkdownHtml(markdown);
  // 去掉代码块里交互用的复制按钮，仅保留干净的语言头与代码正文
  return html.replace(/<button\b[^>]*class="[^"]*\bmd-code-copy\b[^"]*"[^>]*>[\s\S]*?<\/button>/gi, "");
}

function collectKatexStyles(): string {
  if (typeof document === "undefined") return "";
  const rules: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let cssRules: CSSRuleList;
    try {
      cssRules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(cssRules)) {
      const text = rule.cssText;
      if (
        (typeof CSSRule !== "undefined" && rule.type === CSSRule.FONT_FACE_RULE && /KaTeX/i.test(text)) ||
        text.includes(".katex")
      ) {
        rules.push(text);
      }
    }
  }
  return rules.join("\n");
}

function renderMessageAttachments(msg: PdfMessage): string {
  const atts = msg.attachments ?? [];
  if (atts.length === 0) return "";
  const images: string[] = [];
  const files: string[] = [];
  for (let i = 0; i < atts.length; i += 1) {
    const att = atts[i];
    const src = att.dataUrl || (att.kind === "image" ? att.url : "");
    if (att.kind === "image" && src) {
      images.push(
        `<figure class="pdf-image-card"><img src="${escapeHtml(src)}" alt="${escapeHtml(att.label || `图片 #${i + 1}`)}" /><figcaption>${escapeHtml(att.label || `图片 #${i + 1}`)}</figcaption></figure>`,
      );
    } else {
      const tokText = att.tokenCount !== undefined ? ` (${att.tokenCount.toLocaleString()} tok)` : "";
      files.push(`<span class="pdf-chip">${escapeHtml(att.label || `附件 #${i + 1}`)}${escapeHtml(tokText)}</span>`);
    }
  }
  const parts: string[] = [];
  if (images.length > 0) parts.push(`<div class="pdf-image-grid">${images.join("")}</div>`);
  if (files.length > 0) parts.push(`<div class="pdf-chip-row">${files.join("")}</div>`);
  return parts.join("");
}

function renderUserSection(msg: PdfMessage, options: PdfExportOptions): string {
  const timeText = options.includeMetadata ? formatDateTime(msg.createTime) : "";
  const blocks: string[] = [];

  const attsHtml = renderMessageAttachments(msg);
  if (attsHtml) blocks.push(attsHtml);

  if (msg.questionReplies && msg.questionReplies.length > 0) {
    const items = msg.questionReplies
      .map(
        (item) =>
          `<div class="pdf-qa-reply"><strong>${escapeHtml(item.question)}：</strong><span>${escapeHtml(item.answer)}</span></div>`,
      )
      .join("");
    blocks.push(`<div class="pdf-qa-list">${items}</div>`);
  }

  if (msg.annotations && msg.annotations.length > 0) {
    const items = msg.annotations
      .map((item) => {
        if (item.kind === "approval") {
          const scope = item.sourceLabel ? `（${escapeHtml(item.sourceLabel)}）` : "";
          return `<div class="pdf-anno-item"><div class="pdf-anno-label">文档批准${scope}</div><div>✓ ${escapeHtml(item.comment || "已批准该文档")}</div></div>`;
        }
        const scope = item.sourceLabel ? `（${escapeHtml(item.sourceLabel)}）` : "";
        const quote = item.target ? `<blockquote class="pdf-anno-quote">${escapeHtml(item.target)}</blockquote>` : "";
        const commentHtml = item.comment ? `<div>${escapeHtml(item.comment)}</div>` : "";
        const heading = item.kind === "quote" ? "引用内容" : `批注${scope}`;
        return `<div class="pdf-anno-item"><div class="pdf-anno-label">${heading}</div>${quote}${commentHtml}</div>`;
      })
      .join("");
    blocks.push(`<div class="pdf-anno-list">${items}</div>`);
  }

  if (msg.text.trim()) {
    blocks.push(`<div class="pdf-prose">${renderDocumentMarkdown(msg.text)}</div>`);
  }

  if (blocks.length === 0) return "";
  return `
    <section class="pdf-turn pdf-turn--user">
      <div class="pdf-turn-head">
        <span class="pdf-role pdf-role--user">第 ${msg.turnNumber} 轮 提问</span>
        ${timeText ? `<span class="pdf-turn-meta">${escapeHtml(timeText)}</span>` : ""}
      </div>
      <div class="pdf-turn-body">${blocks.join("")}</div>
    </section>
  `;
}

function renderModelSection(msg: PdfMessage, options: PdfExportOptions): string {
  const metaParts: string[] = [];
  if (options.includeMetadata) {
    if (msg.model) metaParts.push(msg.model);
    if (msg.tokenCount !== undefined) metaParts.push(`${msg.tokenCount.toLocaleString()} tok`);
    const t = formatDateTime(msg.createTime);
    if (t) metaParts.push(t);
  }
  if (options.includeGrounding && msg.grounding) {
    metaParts.push("已联网");
  }

  const blocks: string[] = [];

  if (options.includeThoughts && msg.thought?.text?.trim()) {
    const tokLabel =
      options.includeMetadata && msg.thought.tokenCount
        ? `（${msg.thought.tokenCount.toLocaleString()} tok）`
        : "";
    blocks.push(`
      <div class="pdf-thought">
        <div class="pdf-thought-title">思考过程${escapeHtml(tokLabel)}</div>
        <div class="pdf-prose pdf-thought-body">${renderDocumentMarkdown(msg.thought.text)}</div>
      </div>
    `);
  }

  if (msg.errorMessage?.trim()) {
    blocks.push(
      `<div class="pdf-error-box"><strong>请求异常：</strong>${escapeHtml(msg.errorMessage.trim())}</div>`,
    );
  }

  if (msg.toolCalls && msg.toolCalls.length > 0) {
    const stepsHtml = msg.toolCalls
      .map((step, idx) => {
        const statusParts: string[] = [];
        if (step.exitCode !== undefined) statusParts.push(`exit ${step.exitCode}`);
        else if (step.status) statusParts.push(step.status);
        if (step.durationMs !== undefined) {
          statusParts.push(
            step.durationMs >= 1000 ? `${(step.durationMs / 1000).toFixed(1)}s` : `${step.durationMs}ms`,
          );
        }
        const statusStr = statusParts.length > 0 ? `<span class="pdf-tool-status">${escapeHtml(statusParts.join("  "))}</span>` : "";
        return `<li><span class="pdf-tool-tag">#${idx + 1} ${escapeHtml(step.kind)}</span> <span class="pdf-tool-title">${escapeHtml(step.title)}</span> ${statusStr}</li>`;
      })
      .join("");
    blocks.push(`
      <div class="pdf-tools">
        <div class="pdf-tools-title">工具操作（${msg.toolCalls.length} 步）</div>
        <ul class="pdf-tools-list">${stepsHtml}</ul>
      </div>
    `);
  }

  const attsHtml = renderMessageAttachments(msg);
  if (attsHtml) blocks.push(attsHtml);

  if (msg.text.trim()) {
    blocks.push(`<div class="pdf-prose">${renderDocumentMarkdown(msg.text)}</div>`);
  }

  if (msg.questionPrompts && msg.questionPrompts.length > 0) {
    const promptsHtml = msg.questionPrompts
      .map((prompt) => {
        const optsHtml = prompt.options
          .map((opt) => `<span class="pdf-chip">${escapeHtml(opt)}</span>`)
          .join("");
        return `<div class="pdf-prompt-card"><strong>${escapeHtml(prompt.header || prompt.question)}</strong>${prompt.header && prompt.header !== prompt.question ? `<div>${escapeHtml(prompt.question)}</div>` : ""}${optsHtml ? `<div class="pdf-chip-row">${optsHtml}</div>` : ""}</div>`;
      })
      .join("");
    blocks.push(`<div class="pdf-prompt-list">${promptsHtml}</div>`);
  }

  if (options.includeGrounding && msg.grounding) {
    const g = msg.grounding;
    const queriesHtml =
      g.webSearchQueries.length > 0
        ? `<div class="pdf-grounding-queries"><strong>检索词：</strong>${g.webSearchQueries.map((q) => `<span class="pdf-chip">${escapeHtml(q)}</span>`).join("")}</div>`
        : "";
    const sourcesHtml =
      g.groundingSources.length > 0
        ? `<ol class="pdf-grounding-list">${g.groundingSources
            .map(
              (src) =>
                `<li><a href="${escapeHtml(src.uri)}">${escapeHtml(src.title)}</a> <span class="pdf-grounding-uri">${escapeHtml(src.uri)}</span></li>`,
            )
            .join("")}</ol>`
        : "";
    if (queriesHtml || sourcesHtml) {
      blocks.push(`<div class="pdf-grounding"><div class="pdf-grounding-title">联网溯源</div>${queriesHtml}${sourcesHtml}</div>`);
    }
  }

  if (blocks.length === 0) return "";
  return `
    <section class="pdf-turn pdf-turn--model">
      <div class="pdf-turn-head">
        <span class="pdf-role pdf-role--model">AI 回复</span>
        ${metaParts.length > 0 ? `<span class="pdf-turn-meta">${escapeHtml(metaParts.join("  "))}</span>` : ""}
      </div>
      <div class="pdf-turn-body">${blocks.join("")}</div>
    </section>
  `;
}

const PDF_DOCUMENT_CSS = `
  @page {
    size: A4;
    margin: 14mm 14mm 16mm 14mm;
  }
  *, *::before, *::after {
    box-sizing: border-box;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #1f2328;
    font-family: "Microsoft YaHei UI", "PingFang SC", "Segoe UI", system-ui, -apple-system, sans-serif;
    font-size: 13.5px;
    line-height: 1.65;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .pdf-doc {
    max-width: 100%;
    margin: 0 auto;
  }
  .pdf-header {
    padding-bottom: 14px;
    margin-bottom: 18px;
    border-bottom: 1.5px solid #d0d7de;
  }
  .pdf-title {
    margin: 0 0 10px 0;
    font-size: 22px;
    font-weight: 700;
    line-height: 1.3;
    color: #111827;
    word-break: break-word;
  }
  .pdf-meta-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 18px;
    font-size: 12px;
    color: #4b5563;
  }
  .pdf-meta-item strong {
    color: #1f2937;
    font-weight: 600;
  }
  .pdf-meta-path {
    margin-top: 6px;
    font-size: 11.5px;
    color: #4b5563;
    font-family: "Cascadia Code", "Consolas", "SFMono-Regular", monospace;
    word-break: break-all;
  }
  .pdf-system-box {
    margin: 0 0 18px 0;
    padding: 10px 14px;
    background: #f6f8fa;
    border: 1px solid #d8dee4;
    border-radius: 6px;
    font-size: 12.5px;
  }
  .pdf-system-title {
    font-weight: 600;
    color: #374151;
    margin-bottom: 6px;
  }
  .pdf-turn {
    margin-bottom: 16px;
  }
  .pdf-turn--user {
    background: #f0f6ff;
    border: 1px solid #cfe0f5;
    border-radius: 8px;
    padding: 10px 14px;
    break-inside: avoid;
  }
  .pdf-turn--model {
    padding: 6px 2px 14px 2px;
    border-bottom: 1px solid #e5e7eb;
  }
  .pdf-turn--model:last-child {
    border-bottom: 0;
  }
  .pdf-turn-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
    break-after: avoid;
  }
  .pdf-role {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.01em;
  }
  .pdf-role--user {
    color: #0958d9;
  }
  .pdf-role--model {
    color: #111827;
  }
  .pdf-turn-meta {
    font-size: 11.5px;
    color: #6b7280;
    font-variant-numeric: tabular-nums;
  }
  .pdf-prose > :first-child { margin-top: 0; }
  .pdf-prose > :last-child { margin-bottom: 0; }
  .pdf-prose h1, .pdf-prose h2, .pdf-prose h3, .pdf-prose h4 {
    margin: 14px 0 6px 0;
    color: #111827;
    line-height: 1.35;
    break-after: avoid;
  }
  .pdf-prose h1 { font-size: 18px; }
  .pdf-prose h2 { font-size: 16px; }
  .pdf-prose h3 { font-size: 14.5px; }
  .pdf-prose p { margin: 0 0 8px 0; }
  .pdf-prose ul, .pdf-prose ol { margin: 0 0 8px 0; padding-left: 22px; }
  .pdf-prose li { margin: 2px 0; }
  .pdf-prose a { color: #0969da; text-decoration: underline; word-break: break-all; }
  .pdf-prose blockquote {
    margin: 8px 0;
    padding: 6px 12px;
    border-left: 3px solid #cbd5e1;
    background: #f8fafc;
    color: #475569;
    break-inside: avoid;
  }
  .pdf-prose :not(pre) > code {
    font-family: "Cascadia Code", "Consolas", "SFMono-Regular", monospace;
    font-size: 12px;
    padding: 1px 5px;
    border-radius: 4px;
    background: #f3f4f6;
    color: #111827;
  }
  .pdf-prose .md-code-block {
    margin: 10px 0;
    border: 1px solid #d8dee4;
    border-radius: 6px;
    overflow: hidden;
    background: #f8fafc;
    break-inside: avoid;
  }
  .pdf-prose .md-code-head {
    padding: 4px 10px;
    font-size: 11px;
    font-family: "Cascadia Code", "Consolas", monospace;
    color: #57606a;
    background: #eef2f6;
    border-bottom: 1px solid #d8dee4;
  }
  .pdf-prose pre {
    margin: 0;
    padding: 10px 12px;
    overflow-x: hidden;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: "Cascadia Code", "Consolas", "SFMono-Regular", monospace;
    font-size: 11.5px;
    line-height: 1.5;
    background: #f8fafc;
    color: #24292f;
    break-inside: avoid;
  }
  .pdf-prose table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0;
    font-size: 12.5px;
    break-inside: avoid;
  }
  .pdf-prose th, .pdf-prose td {
    border: 1px solid #d0d7de;
    padding: 6px 10px;
    text-align: left;
    vertical-align: top;
  }
  .pdf-prose th {
    background: #f3f4f6;
    font-weight: 600;
  }
  .pdf-prose hr {
    border: 0;
    border-top: 1px solid #d8dee4;
    margin: 12px 0;
  }
  .pdf-thought {
    margin: 0 0 10px 0;
    padding: 8px 12px;
    border-left: 3px solid #94a3b8;
    background: #f8fafc;
    border-radius: 0 6px 6px 0;
    color: #475569;
    font-size: 12.5px;
  }
  .pdf-thought-title {
    font-weight: 600;
    font-size: 12px;
    color: #334155;
    margin-bottom: 4px;
    break-after: avoid;
  }
  .pdf-tools {
    margin: 0 0 10px 0;
    padding: 8px 12px;
    border: 1px solid #e2e8f0;
    background: #f8fafc;
    border-radius: 6px;
    font-size: 12px;
  }
  .pdf-tools-title {
    font-weight: 600;
    color: #334155;
    margin-bottom: 4px;
    break-after: avoid;
  }
  .pdf-tools-list {
    margin: 0;
    padding-left: 16px;
  }
  .pdf-tools-list li {
    margin: 2px 0;
    color: #374151;
  }
  .pdf-tool-tag {
    font-family: "Cascadia Code", "Consolas", monospace;
    font-size: 11px;
    color: #0958d9;
  }
  .pdf-tool-status {
    color: #6b7280;
    font-size: 11px;
  }
  .pdf-error-box {
    margin: 0 0 10px 0;
    padding: 8px 12px;
    border: 1px solid #fecaca;
    background: #fef2f2;
    color: #991b1b;
    border-radius: 6px;
    font-size: 12.5px;
  }
  .pdf-grounding {
    margin-top: 10px;
    padding: 8px 12px;
    border: 1px solid #e2e8f0;
    background: #f8fafc;
    border-radius: 6px;
    font-size: 12px;
    break-inside: avoid;
  }
  .pdf-grounding-title {
    font-weight: 600;
    color: #334155;
    margin-bottom: 4px;
  }
  .pdf-grounding-queries {
    margin-bottom: 6px;
  }
  .pdf-grounding-list {
    margin: 0;
    padding-left: 18px;
  }
  .pdf-grounding-list li {
    margin: 2px 0;
  }
  .pdf-grounding-uri {
    color: #6b7280;
    font-size: 11px;
    word-break: break-all;
  }
  .pdf-chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 4px 0 8px 0;
  }
  .pdf-chip {
    display: inline-block;
    padding: 1px 7px;
    border-radius: 4px;
    border: 1px solid #d0d7de;
    background: #f3f4f6;
    font-size: 11.5px;
    color: #374151;
  }
  .pdf-image-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin: 6px 0 10px 0;
  }
  .pdf-image-card {
    margin: 0;
    max-width: 100%;
    break-inside: avoid;
  }
  .pdf-image-card img {
    display: block;
    max-width: 100%;
    max-height: 360px;
    border-radius: 6px;
    border: 1px solid #d8dee4;
  }
  .pdf-image-card figcaption {
    margin-top: 3px;
    font-size: 11px;
    color: #6b7280;
  }
  .pdf-qa-list, .pdf-anno-list, .pdf-prompt-list {
    display: grid;
    gap: 6px;
    margin-bottom: 8px;
  }
  .pdf-qa-reply, .pdf-anno-item, .pdf-prompt-card {
    padding: 6px 10px;
    background: #ffffff;
    border: 1px solid #dbe4f0;
    border-radius: 6px;
    font-size: 12.5px;
  }
  .pdf-anno-label {
    font-size: 11.5px;
    font-weight: 600;
    color: #4b5563;
    margin-bottom: 3px;
  }
  .pdf-anno-quote {
    margin: 0 0 4px 0;
    padding-left: 8px;
    border-left: 2px solid #94a3b8;
    color: #64748b;
  }
  /* 纸面浅色代码语法高亮（GitHub Light 风格） */
  .hljs-comment, .hljs-quote { color: #6e7781; font-style: italic; }
  .hljs-keyword, .hljs-selector-tag, .hljs-subst { color: #cf222e; font-weight: 600; }
  .hljs-number, .hljs-literal, .hljs-variable, .hljs-template-variable { color: #0550ae; }
  .hljs-string, .hljs-doctag { color: #0a3069; }
  .hljs-title, .hljs-section, .hljs-selector-id { color: #8250df; font-weight: 600; }
  .hljs-type, .hljs-class .hljs-title, .hljs-built_in { color: #953800; }
  .hljs-attr, .hljs-attribute, .hljs-name { color: #116329; }
  .hljs-addition { color: #116329; background-color: #dafbe1; }
  .hljs-deletion { color: #82071e; background-color: #ffebe9; }
`;

export function buildPdfDocumentHtml(
  detail: ConversationDetail,
  options: PdfExportOptions,
): string {
  const title = detail.title?.trim() || detail.id || "conversation";
  const katexCss = collectKatexStyles();

  const metaItems: string[] = [];
  if (options.includeMetadata) {
    if (options.sourceLabel || detail.source) {
      metaItems.push(`<span class="pdf-meta-item"><strong>来源：</strong>${escapeHtml(options.sourceLabel || detail.source)}</span>`);
    }
    if (detail.modelLabel || detail.model) {
      metaItems.push(`<span class="pdf-meta-item"><strong>模型：</strong>${escapeHtml(detail.modelLabel || detail.model)}</span>`);
    }
    const updated = formatDateTime(detail.endedAt || detail.updatedAt);
    if (updated) {
      metaItems.push(`<span class="pdf-meta-item"><strong>更新时间：</strong>${escapeHtml(updated)}</span>`);
    }
    metaItems.push(
      `<span class="pdf-meta-item"><strong>轮次：</strong>${detail.stats.turnCount}</span>`,
      `<span class="pdf-meta-item"><strong>Token：</strong>${detail.stats.totalTokens.toLocaleString()}</span>`,
    );
    if (detail.gitBranch) {
      metaItems.push(`<span class="pdf-meta-item"><strong>分支：</strong>${escapeHtml(detail.gitBranch)}</span>`);
    }
  }

  const folderHtml =
    options.includeMetadata && detail.cwd
      ? `<div class="pdf-meta-path">工作区：${escapeHtml(detail.cwd)}</div>`
      : "";

  const systemHtml =
    options.includeMetadata && detail.systemInstruction?.trim()
      ? `<section class="pdf-system-box"><div class="pdf-system-title">系统提示词</div><div class="pdf-prose">${renderDocumentMarkdown(detail.systemInstruction)}</div></section>`
      : "";

  const bodySections = detail.messages
    .map((msg) => (msg.role === "user" ? renderUserSection(msg, options) : renderModelSection(msg, options)))
    .filter(Boolean)
    .join("\n");

  const baseTag = options.baseHref ? `<base href="${escapeHtml(options.baseHref)}" />` : "";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(title)}</title>
  ${baseTag}
  <style>${katexCss}\n${PDF_DOCUMENT_CSS}</style>
</head>
<body>
  <article class="pdf-doc">
    <header class="pdf-header">
      <h1 class="pdf-title">${escapeHtml(title)}</h1>
      ${metaItems.length > 0 ? `<div class="pdf-meta-grid">${metaItems.join("")}</div>` : ""}
      ${folderHtml}
    </header>
    ${systemHtml}
    <main class="pdf-stream">
      ${bodySections}
    </main>
  </article>
</body>
</html>`;
}

/**
 * 纯网页浏览器访问时的隔离打印兜底：在隐藏 iframe 中加载纯净 PDF 文档并仅打印该文档，完全不干扰主界面。
 */
export async function printHtmlInHiddenIframe(html: string, title: string): Promise<void> {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.left = "-99999px";
  iframe.style.top = "0";
  iframe.style.width = "840px";
  iframe.style.height = "1px";
  iframe.style.border = "0";
  iframe.style.visibility = "hidden";
  iframe.setAttribute("aria-hidden", "true");

  const prevTitle = document.title;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    document.title = prevTitle;
    iframe.remove();
  };

  try {
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      iframe.addEventListener("load", done, { once: true });
      iframe.srcdoc = html;
      document.body.appendChild(iframe);
      setTimeout(done, 1500);
    });
    const win = iframe.contentWindow;
    if (!win) return;
    if (win.document.fonts?.ready) {
      await win.document.fonts.ready.catch(() => undefined);
    }
    document.title = title;
    win.addEventListener("afterprint", cleanup, { once: true });
    win.focus();
    win.print();
  } finally {
    setTimeout(cleanup, 600);
  }
}
