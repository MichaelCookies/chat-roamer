import { onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";

/** 正文选段是本次草稿的快照，不是可回读整轮的 MailReference。 */
export interface ReaderExcerpt {
  turn: number;
  role: "user" | "model";
  text: string;
}

export function withExcerpts(input: string, excerpts: readonly ReaderExcerpt[] = []): string {
  const blocks = excerpts.map(({ turn, role, text }) => {
    const label = role === "user" ? "提问" : "回复";
    return `引用第 ${turn} 轮${label}：\n${text.replace(/^/gm, "> ")}`;
  });
  return [...blocks, input.trim()].filter(Boolean).join("\n\n");
}

function selectionTarget(stream: HTMLElement | null) {
  const selection = stream?.ownerDocument.getSelection();
  if (!stream || !selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const bodyAt = (node: Node) => {
    const el = node.nodeType === 1 ? node as Element : node.parentElement;
    const body = el?.closest<HTMLElement>("article[data-turn][data-role] > [data-reader-body]");
    return body?.parentElement?.parentElement === stream ? body : null;
  };
  const start = bodyAt(range.startContainer);
  const end = bodyAt(range.endContainer);
  if (!start && !end) return null;
  // 跨卡片选区可能夹有工具输出、折叠内容或其他轮次，不能隐式扩大引用范围。
  return { selection, body: start === end ? start : null };
}

// Chromium 的 Selection.toString() 仍包含跨过的 user-select:none 工具栏。
// 同步排除阅读器装饰和重复的公式辅助文本，保留浏览器对换行、缩进、表格的处理。
function selectedText(selection: Selection, body: HTMLElement): string {
  const range = selection.getRangeAt(0);
  const excluded = Array.from(body.querySelectorAll<HTMLElement>(".md-code-toolbar, .katex-mathml"))
    .filter(el => range.intersectsNode(el))
    .map(el => ({ el, display: el.style.display }));
  try {
    for (const { el } of excluded) el.style.display = "none";
    return selection.toString().replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "");
  } finally {
    for (const { el, display } of excluded) el.style.display = display;
  }
}

export function useReaderSelection(stream: Ref<HTMLElement | null>) {
  const hasSelection = ref(false);
  const sync = () => { hasSelection.value = !!selectionTarget(stream.value); };
  watch(stream, sync, { flush: "post" });
  onMounted(() => document.addEventListener("selectionchange", sync));
  onBeforeUnmount(() => document.removeEventListener("selectionchange", sync));

  // 只在点击时复制正文；不把 Range 或归档内容长期留在响应式状态里。
  function takeSelection(): ReaderExcerpt | null {
    const target = selectionTarget(stream.value);
    const article = target?.body?.parentElement;
    const turn = Number(article?.dataset.turn);
    const role = article?.dataset.role;
    if (!target?.body || !Number.isSafeInteger(turn) || turn < 1 || (role !== "user" && role !== "model")) return null;
    const text = selectedText(target.selection, target.body);
    if (!text.trim()) return null;
    target.selection.removeAllRanges();
    hasSelection.value = false;
    return { text, turn, role };
  }
  return { hasSelection, takeSelection };
}
