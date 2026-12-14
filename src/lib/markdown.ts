import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cmake from "highlight.js/lib/languages/cmake";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import katex from "katex";
import { Marked, Renderer, type TokenizerAndRendererExtension, type Tokens } from "marked";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cmake", cmake);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("go", go);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("java", java);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("powershell", powershell);
hljs.registerLanguage("python", python);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);
hljs.registerAliases(["sh", "zsh", "shell"], { languageName: "bash" });
hljs.registerAliases(["js", "mjs", "cjs"], { languageName: "javascript" });
hljs.registerAliases(["ts", "mts", "cts"], { languageName: "typescript" });
hljs.registerAliases(["py"], { languageName: "python" });
hljs.registerAliases(["ps1", "pwsh"], { languageName: "powershell" });
hljs.registerAliases(["html", "svg"], { languageName: "xml" });
hljs.registerAliases(["yml"], { languageName: "yaml" });
hljs.registerAliases(["toml"], { languageName: "ini" });
hljs.registerAliases(["h", "hpp", "cc", "cxx"], { languageName: "cpp" });

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderKatex(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return `<code>${escapeHtml(tex)}</code>`;
  }
}

const blockMathExtension: TokenizerAndRendererExtension = {
  name: "blockMath",
  level: "block",
  start(src: string) {
    return src.indexOf("$$");
  },
  tokenizer(src: string) {
    const match = src.match(/^\$\$([\s\S]+?)\$\$(?:\s*(?:\n|$))/);
    if (!match) return undefined;
    return {
      type: "blockMath",
      raw: match[0],
      text: match[1].trim(),
    };
  },
  renderer(token) {
    return `<div class="katex-block-wrap">${renderKatex(String(token.text || ""), true)}</div>\n`;
  },
};

const inlineMathExtension: TokenizerAndRendererExtension = {
  name: "inlineMath",
  level: "inline",
  start(src: string) {
    return src.indexOf("$");
  },
  tokenizer(src: string) {
    if (src.startsWith("$$")) return undefined;
    // 排除价格写法如 $100 或前后带空格的独立 $
    const match = src.match(/^\$(?!\s)((?:\\.|[^$\n\\])+?)(?<!\s)\$/);
    if (!match) return undefined;
    const inner = match[1];
    // 避免把 "$100 和 $200" 识别为公式：纯数字开头且不含反斜杠/数学运算符时不作为数学公式
    if (/^\d+(?:[.,]\d+)?(?:\s|$)/.test(inner) && !/[\\^_{}=<>]/.test(inner)) {
      return undefined;
    }
    return {
      type: "inlineMath",
      raw: match[0],
      text: inner,
    };
  },
  renderer(token) {
    return renderKatex(String(token.text || ""), false);
  },
};

const PLAIN_TEXT_LANGS = new Set([
  "",
  "text",
  "txt",
  "plain",
  "plaintext",
  "log",
  "output",
  "console",
]);

const MAX_HIGHLIGHT_CODE_CHARS = 48_000;

const markedInstance = new Marked({
  gfm: true,
  breaks: true,
});

markedInstance.use({
  extensions: [blockMathExtension, inlineMathExtension],
  renderer: {
    code({ text, lang }) {
      const language = (lang || "").trim().toLowerCase();
      let highlighted = "";
      let resolvedLang = language || "text";
      if (
        text.length <= MAX_HIGHLIGHT_CODE_CHARS &&
        !PLAIN_TEXT_LANGS.has(language) &&
        hljs.getLanguage(language)
      ) {
        highlighted = hljs.highlight(text, { language }).value;
      } else {
        highlighted = escapeHtml(text);
      }
      return `<div class="md-code-block" data-lang="${escapeHtml(resolvedLang)}"><pre><code class="hljs language-${escapeHtml(resolvedLang)}">${highlighted}</code></pre></div>\n`;
    },
    table(token: Tokens.Table) {
      const html = Renderer.prototype.table.call(this, token);
      return `<div class="md-table-wrap">${html}</div>\n`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const safeHref = href || "#";
      if (/^file:\/\//i.test(safeHref)) {
        let decodedPath = safeHref;
        try {
          const url = new URL(safeHref);
          let pathname = decodeURIComponent(url.pathname);
          if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1);
          decodedPath = pathname;
        } catch {
          decodedPath = safeHref.replace(/^file:\/\/\/?/i, "");
        }
        return `<code class="md-file-ref" title="${escapeHtml(decodedPath)}">${text}</code>`;
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      const isExternal = /^https?:\/\//i.test(safeHref);
      const relAttr = isExternal
        ? ' target="_blank" rel="noopener noreferrer"'
        : "";
      return `<a href="${escapeHtml(safeHref)}"${titleAttr}${relAttr}>${text}</a>`;
    },
  },
});

/**
 * CommonMark 规范中，`**` 紧邻中文全角括号/引号且内侧带空格或标点时会被判定为非左右翼分隔符导致原样输出。
 * 在代码块之外将该类中文标点加粗安全规范化为 <strong>...</strong>。
 */
function normalizeCjkBold(markdown: string): string {
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg.replace(
        /\*\*(?:\s*([「『【（《“‘][^*\n]{1,160}?)|([^* \n][^*\n]{0,159}?[」』】）》”’])\s*)\*\*/g,
        (_m, startMatch?: string, endMatch?: string) => {
          const inner = (startMatch ?? endMatch ?? "").trim();
          return `<strong>${escapeHtml(inner)}</strong>`;
        },
      );
    })
    .join("");
}

function highlightUserSlashCommandsInMarkdown(markdown: string): string {
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg.replace(
        /(^|\n)(\/[a-z][a-z0-9_-]{1,31})(?=[ \t\r\n]|$)/gi,
        (_m, prefix: string, cmd: string) =>
          `${prefix}<span class="user-slash-cmd">${escapeHtml(cmd)}</span>`,
      );
    })
    .join("");
}

const MAX_MARKDOWN_CACHE = 500;
const MARKDOWN_HTML_CACHE = new Map<string, string>();

export function renderMarkdownHtml(
  markdownText: string,
  options?: { highlightSlashCommands?: boolean },
): string {
  if (!markdownText) return "";
  const cacheKey = options?.highlightSlashCommands
    ? `1:${markdownText}`
    : `0:${markdownText}`;
  const cached = MARKDOWN_HTML_CACHE.get(cacheKey);
  if (cached !== undefined) {
    MARKDOWN_HTML_CACHE.delete(cacheKey);
    MARKDOWN_HTML_CACHE.set(cacheKey, cached);
    return cached;
  }

  let prepared = normalizeCjkBold(markdownText);
  if (options?.highlightSlashCommands) {
    prepared = highlightUserSlashCommandsInMarkdown(prepared);
  }
  const rawHtml = markedInstance.parse(prepared, { async: false }) as string;
  const sanitized = DOMPurify.sanitize(rawHtml, {
    ADD_TAGS: [
      "math",
      "semantics",
      "mrow",
      "mi",
      "mo",
      "mn",
      "msup",
      "msub",
      "msubsup",
      "mfrac",
      "msqrt",
      "mroot",
      "mtable",
      "mtr",
      "mtd",
      "mtext",
      "mspace",
      "annotation",
      "svg",
      "path",
      "line",
    ],
    ADD_ATTR: [
      "class",
      "style",
      "data-lang",
      "aria-hidden",
      "target",
      "rel",
      "xmlns",
      "encoding",
      "mathvariant",
      "viewBox",
      "d",
      "width",
      "height",
      "preserveAspectRatio",
      "x1",
      "y1",
      "x2",
      "y2",
    ],
  });

  MARKDOWN_HTML_CACHE.set(cacheKey, sanitized);
  if (MARKDOWN_HTML_CACHE.size > MAX_MARKDOWN_CACHE) {
    const oldestKey = MARKDOWN_HTML_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      MARKDOWN_HTML_CACHE.delete(oldestKey);
    }
  }
  return sanitized;
}

export async function writeClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  document.body.removeChild(textarea);
}

export function enhanceCodeBlocks(root: HTMLElement | null): void {
  if (!root) return;
  const blocks = root.querySelectorAll<HTMLElement>(".md-code-block");
  for (const block of blocks) {
    if (block.querySelector(".md-code-toolbar")) continue;
    const pre = block.querySelector("pre");
    const code = pre?.querySelector("code");
    if (!pre || !code) continue;

    const lang = block.getAttribute("data-lang") || "text";
    const toolbar = document.createElement("div");
    toolbar.className = "md-code-toolbar";

    const langLabel = document.createElement("span");
    langLabel.className = "md-code-lang";
    langLabel.textContent = lang;

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "md-code-copy";
    copyBtn.textContent = "复制";
    copyBtn.setAttribute("aria-label", `复制 ${lang} 代码`);

    let resetTimer: ReturnType<typeof setTimeout> | null = null;
    copyBtn.addEventListener("click", () => {
      void writeClipboard(code.textContent || "").then(() => {
        copyBtn.textContent = "已复制";
        copyBtn.classList.add("is-copied");
        if (resetTimer) clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
          copyBtn.textContent = "复制";
          copyBtn.classList.remove("is-copied");
          resetTimer = null;
        }, 1800);
      });
    });

    toolbar.append(langLabel, copyBtn);
    block.insertBefore(toolbar, pre);
  }
}
