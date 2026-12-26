import { formatGeminiModelName } from "../lib/model-names";
import { toConversationSummary } from "../../shared/markdown-export";
import { decodeConversationId, parseAiStudioJson } from "./parser";
import type { ConversationDetail, ConversationSummary, SearchHit, SearchMatch } from "../../shared/types";

interface Entry { filename: string; stamp: string; summary: ConversationSummary }
const summaries = new Map<string, Entry>();
const indexedStamps = new Map<string, string>();
const details = new Map<string, { stamp: string; detail: ConversationDetail }>();
const maxSize = 64 * 1024 * 1024;
let weight = 0;

function forget(filename: string) {
  const cached = details.get(filename);
  if (cached) weight -= cached.detail.sizeBytes;
  details.delete(filename);
}

async function load(ctx: PluginContext, filename: string, stat: { size: number; mtimeMs: number }) {
  const stamp = `${stat.mtimeMs}:${stat.size}`;
  const cached = details.get(filename);
  forget(filename);
  let detail: ConversationDetail | null;
  if (cached?.stamp === stamp) detail = cached.detail;
  else {
    const text = await ctx.fs!.readText(filename, maxSize);
    detail = parseAiStudioJson(text, {
      filename, sizeBytes: stat.size, updatedAt: new Date(stat.mtimeMs).toISOString(),
    });
  }
  if (!detail) return null;
  detail.modelLabel = formatGeminiModelName(detail.model);
  forget(filename);
  details.set(filename, { stamp, detail });
  weight += stat.size;
  while (details.size > 20 || weight > maxSize) forget(details.keys().next().value!);
  return detail;
}

export function parseImportFile(
  _ctx: PluginContext,
  rawText: string,
  fileInfo: { filename: string; sizeBytes: number; updatedAt: string },
) {
  if (typeof rawText !== "string" || !rawText.trim()) return null;
  const detail = parseAiStudioJson(rawText, {
    filename: String(fileInfo?.filename || "imported.json"),
    sizeBytes:
      Number(fileInfo?.sizeBytes) || new TextEncoder().encode(rawText).byteLength,
    updatedAt: String(fileInfo?.updatedAt || new Date().toISOString()),
  });
  if (!detail) return null;
  detail.modelLabel = formatGeminiModelName(detail.model);
  return detail;
}

export async function readDetail(ctx: PluginContext, id: string) {
  const name = decodeConversationId(id);
  if (!name || /[\\/\0]/.test(name) || name === "." || name === "..") return null;
  try {
    const stat = await ctx.fs!.stat(name);
    if (stat?.isFile && stat.size && stat.size <= maxSize) return await load(ctx, name, stat);
  } catch { /* 缺失、越界、无法解析的文件均不可读取 */ }
  forget(name);
  return null;
}

async function scan(ctx: PluginContext, refresh: boolean) {
  const names = await ctx.fs!.entries();
  if (refresh) {
    // 强刷时清空摘要缓存与已建全文索引标记，待下次搜索时按需重建 FTS 行。
    summaries.clear();
    indexedStamps.clear();
    await ctx.searchIndex!.removeMissingIds([]);
  }
  const next = new Map<string, Entry>();
  for (const { name, isFile } of names) {
    if (!isFile) continue;
    if (name.startsWith(".") || /[\\/\0]/.test(name)) continue;
    let detail: ConversationDetail | null;
    let stamp: string;
    try {
      const stat = await ctx.fs!.stat(name);
      if (!stat?.isFile || !stat.size || stat.size > maxSize) continue;
      stamp = `${stat.mtimeMs}:${stat.size}`;
      const cached = summaries.get(name);
      if (cached?.stamp === stamp) {
        next.set(name, cached);
        continue;
      }
      if (refresh) forget(name);
      detail = await load(ctx, name, stat);
    } catch { continue; }
    if (!detail) continue;
    const summary = toConversationSummary(detail);
    next.set(name, { filename: name, summary, stamp });
  }
  const items = [...next.values()];
  for (const name of details.keys()) if (!next.has(name)) forget(name);
  for (const name of indexedStamps.keys()) if (!next.has(name)) indexedStamps.delete(name);
  summaries.clear();
  for (const [key, item] of next) summaries.set(key, item);
  return items;
}

async function syncSearchIndex(ctx: PluginContext, items: Entry[]) {
  const pendingDocs: Array<{ id: string; title: string; stamp: string; body: string }> = [];
  for (const item of items) {
    if (indexedStamps.get(item.filename) === item.stamp) continue;
    const detail = await readDetail(ctx, item.summary.id);
    if (!detail) continue;
    const body = detail.messages.map((m) => `${m.text}\n${m.thought?.text ?? ""}`).join("\n");
    pendingDocs.push({ id: detail.id, title: detail.title, stamp: item.stamp, body });
    indexedStamps.set(item.filename, item.stamp);
  }
  if (pendingDocs.length > 0) {
    await ctx.searchIndex!.upsertDocuments(pendingDocs);
  }
  await ctx.searchIndex!.removeMissingIds(items.map((item) => item.summary.id));
}

// 同一实例的增量扫描有序提交，避免旧扫描误删新索引。单篇读取无需等待扫描。
let tail = Promise.resolve();
export function scanSummaries(ctx: PluginContext, options?: { refresh?: boolean }) {
  const task = tail.then(() => scan(ctx, !!options?.refresh));
  tail = task.then(() => {}, () => {});
  return task;
}

function buildSnippet(text: string, queryLower: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const idx = flat.toLowerCase().indexOf(queryLower);
  if (idx < 0) return flat.slice(0, 140);
  const start = Math.max(0, idx - 46);
  const end = Math.min(flat.length, idx + queryLower.length + 74);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < flat.length ? "…" : "";
  return `${prefix}${flat.slice(start, end)}${suffix}`;
}

export async function searchConversations(ctx: PluginContext, query: string, options: { includeThoughts?: boolean } = {}) {
  const queryLower = query.trim().toLowerCase();
  if (!queryLower || !(await ctx.fs!.stat("").catch(() => null))?.isDirectory) return [];
  const items = await scanSummaries(ctx);
  const syncTask = tail.then(() => syncSearchIndex(ctx, items));
  tail = syncTask.then(() => {}, () => {});
  await syncTask;
  const candidates = new Set((await ctx.searchIndex!.search(queryLower, items.length)).map(row => row.id));
  const includeThoughts = !!options.includeThoughts;
  const hits: SearchHit[] = [];
  // FTS 只缩小候选集。正文、思考与标题按原始语义逐条复核，再生成片段与命中次数。
  for (const { summary } of items) {
    if (!candidates.has(summary.id)) continue;
    const detail = await readDetail(ctx, summary.id);
    if (!detail) continue;
    const matches: SearchMatch[] = [];
    let totalMatches = 0;

    if (detail.title.toLowerCase().includes(queryLower)) {
      totalMatches += 1;
      matches.push({
        messageId: detail.messages[0]?.id ?? "msg-1",
        turnNumber: 1,
        role: "user",
        inThought: false,
        snippet: detail.title,
      });
    }

    for (const msg of detail.messages) {
      if (msg.text && msg.text.toLowerCase().includes(queryLower)) {
        totalMatches += 1;
        if (matches.length < 5) {
          matches.push({
            messageId: msg.id,
            turnNumber: msg.turnNumber,
            role: msg.role,
            inThought: false,
            snippet: buildSnippet(msg.text, queryLower),
          });
        }
      }
      if (
        includeThoughts &&
        msg.thought?.text &&
        msg.thought.text.toLowerCase().includes(queryLower)
      ) {
        totalMatches += 1;
        if (matches.length < 5) {
          matches.push({
            messageId: msg.id,
            turnNumber: msg.turnNumber,
            role: "model",
            inThought: true,
            snippet: buildSnippet(msg.thought.text, queryLower),
          });
        }
      }
    }

    if (totalMatches > 0) {
      hits.push({
        conversationId: detail.id,
        source: "aistudio",
        title: detail.title,
        modelLabel: detail.modelLabel,
        updatedAt: detail.updatedAt,
        totalMatches,
        matches,
      });
    }
  }

  hits.sort((a, b) => b.totalMatches - a.totalMatches);
  return hits;
}

export async function listConversations(ctx: PluginContext, options: { refresh?: boolean } = {}) {
  const dirExists = !!(await ctx.fs!.stat("").catch(() => null))?.isDirectory;
  const records = dirExists ? await scanSummaries(ctx, options) : [];
  const items = records.map(({ summary }) => summary);
  const totals = { conversations: items.length, turns: 0, tokens: 0, thoughtTokens: 0, groundingReplies: 0 };
  for (const { stats } of items) {
    totals.turns += stats.turnCount;
    totals.tokens += stats.totalTokens;
    totals.thoughtTokens += stats.thoughtTokens;
    totals.groundingReplies += stats.groundingCount;
  }
  return { archiveDir: ctx.rootDir, source: ctx.pluginId, dirExists, items, totals };
}
