import { timeSlice, yieldToIO } from "../index-refresh";
import fs from "node:fs";
import path from "node:path";
import {
  normalizeMeta,
  toConversationSummary,
} from "../../../shared/markdown-export";
import {
  decodeConversationId,
  parseAiStudioJson,
} from "../../../shared/providers/aistudio-parser";
import type {
  ArchiveListResponse,
  ConversationDetail,
  ConversationMeta,
  ConversationSummary,
  SearchHit,
  SearchMatch,
} from "../../../shared/types";
import { estimateDetailWeight, LruCache } from "../../lru-cache";
import { LocalMetaStore } from "../../meta-store";
import type {
  ArchiveSourceInstance,
  ArchiveSourcePlugin,
  SourceSearchOptions,
} from "../types";

interface CachedSummaryEntry {
  mtimeMs: number;
  sizeBytes: number;
  summary: Omit<ConversationSummary, "meta">;
}

interface CachedDetailEntry {
  mtimeMs: number;
  sizeBytes: number;
  detail: ConversationDetail;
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

function stripMeta(summary: ConversationSummary): Omit<ConversationSummary, "meta"> {
  const { meta: _meta, ...rest } = summary;
  return rest;
}

export class AiStudioArchiveInstance implements ArchiveSourceInstance {
  readonly sourceId = "aistudio";
  private rootDir: string;
  private readonly metaStore: LocalMetaStore;
  private summaryCache = new Map<string, CachedSummaryEntry>();
  private detailCache = new LruCache<string, CachedDetailEntry>({
    maxEntries: 20,
    maxWeightBytes: 64 * 1024 * 1024,
  });

  constructor(rootDir: string, metaStore: LocalMetaStore) {
    this.rootDir = path.resolve(rootDir);
    this.metaStore = metaStore;
  }

  getRootDir(): string {
    return this.rootDir;
  }

  async setRootDir(nextDir: string): Promise<ArchiveListResponse> {
    const resolved = path.resolve(nextDir.trim());
    const stat = await fs.promises.stat(resolved);
    if (!stat.isDirectory()) {
      throw new Error("指定路径不是有效的文件夹");
    }
    this.rootDir = resolved;
    this.summaryCache.clear();
    this.detailCache.clear();
    return this.listConversations({ refresh: true });
  }

  private resolveSafeFilePath(filename: string): string | null {
    if (
      !filename ||
      filename.includes("/") ||
      filename.includes("\\") ||
      filename.includes("\0") ||
      filename === "." ||
      filename === ".."
    ) {
      return null;
    }
    const base = path.resolve(this.rootDir);
    const target = path.resolve(base, filename);
    if (!target.startsWith(base + path.sep)) {
      return null;
    }
    return target;
  }

  private resolveMeta(
    filename: string,
    allMeta: Record<string, ConversationMeta>,
  ): ConversationMeta {
    return normalizeMeta(allMeta[`aistudio:${filename}`] ?? allMeta[filename]);
  }

  private async loadFileDetail(
    filename: string,
    allMeta: Record<string, ConversationMeta>,
  ): Promise<ConversationDetail | null> {
    const fullPath = this.resolveSafeFilePath(filename);
    if (!fullPath) return null;

    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(fullPath);
    } catch {
      this.summaryCache.delete(filename);
      this.detailCache.delete(filename);
      return null;
    }

    if (!stat.isFile() || stat.size === 0 || stat.size > 64 * 1024 * 1024) {
      return null;
    }

    const meta = this.resolveMeta(filename, allMeta);
    const cached = this.detailCache.get(filename);
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.sizeBytes === stat.size
    ) {
      return {
        ...cached.detail,
        meta,
      };
    }

    let rawText: string;
    try {
      rawText = await fs.promises.readFile(fullPath, "utf-8");
    } catch {
      return null;
    }

    const trimmedStart = rawText.trimStart();
    if (!trimmedStart.startsWith("{")) {
      return null;
    }

    const parsed = parseAiStudioJson(
      rawText,
      {
        filename,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      },
      meta,
    );

    if (!parsed) return null;

    this.summaryCache.set(filename, {
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      summary: stripMeta(toConversationSummary(parsed)),
    });
    this.detailCache.set(
      filename,
      {
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
        detail: parsed,
      },
      estimateDetailWeight(parsed),
    );

    return parsed;
  }

  private async loadFileSummary(
    filename: string,
    allMeta: Record<string, ConversationMeta>,
    forceRefresh = false,
  ): Promise<ConversationSummary | null> {
    const fullPath = this.resolveSafeFilePath(filename);
    if (!fullPath) return null;

    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(fullPath);
    } catch {
      this.summaryCache.delete(filename);
      this.detailCache.delete(filename);
      return null;
    }

    if (!stat.isFile() || stat.size === 0 || stat.size > 64 * 1024 * 1024) {
      return null;
    }

    const meta = this.resolveMeta(filename, allMeta);
    if (!forceRefresh) {
      const cachedSummary = this.summaryCache.get(filename);
      if (
        cachedSummary &&
        cachedSummary.mtimeMs === stat.mtimeMs &&
        cachedSummary.sizeBytes === stat.size
      ) {
        return {
          ...cachedSummary.summary,
          meta,
        };
      }
    }

    const detail = await this.loadFileDetail(filename, allMeta);
    return detail ? toConversationSummary(detail) : null;
  }

  private async listCandidateFilenames(): Promise<{
    dirExists: boolean;
    filenames: string[];
  }> {
    if (!fs.existsSync(this.rootDir)) {
      return { dirExists: false, filenames: [] };
    }

    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(this.rootDir, {
        withFileTypes: true,
      });
    } catch {
      return { dirExists: false, filenames: [] };
    }

    const shouldYield = timeSlice();
    const filenames: string[] = [];
    for (const entry of entries) {
      if (shouldYield()) await yieldToIO();
      if (!entry.isFile()) continue;
      if (entry.name.startsWith(".")) continue;
      filenames.push(entry.name);
    }
    return { dirExists: true, filenames };
  }

  async listConversations(
    options: { refresh?: boolean } = {},
  ): Promise<ArchiveListResponse> {
    const { dirExists, filenames } = await this.listCandidateFilenames();
    if (!dirExists) {
      return {
        archiveDir: this.rootDir,
        source: "aistudio",
        dirExists: false,
        items: [],
        totals: {
          conversations: 0,
          turns: 0,
          tokens: 0,
          thoughtTokens: 0,
          groundingReplies: 0,
        },
      };
    }

    const allMeta = await this.metaStore.getAll();
    const presentFilenames = new Set(filenames);
    const shouldYield = timeSlice();
    const items: ConversationSummary[] = [];

    for (const filename of filenames) {
      if (shouldYield()) await yieldToIO();
      const item = await this.loadFileSummary(
        filename,
        allMeta,
        Boolean(options.refresh),
      );
      if (item) {
        items.push(item);
      }
    }

    for (const cachedName of this.summaryCache.keys()) {
      if (shouldYield()) await yieldToIO();
      if (!presentFilenames.has(cachedName)) {
        this.summaryCache.delete(cachedName);
        this.detailCache.delete(cachedName);
      }
    }

    items.sort((a, b) => {
      if (a.meta.starred !== b.meta.starred) {
        return a.meta.starred ? -1 : 1;
      }
      const timeA = a.endedAt || a.updatedAt;
      const timeB = b.endedAt || b.updatedAt;
      return timeB.localeCompare(timeA);
    });

    let turns = 0;
    let tokens = 0;
    let thoughtTokens = 0;
    let groundingReplies = 0;

    for (const item of items) {
      if (shouldYield()) await yieldToIO();
      turns += item.stats.turnCount;
      tokens += item.stats.totalTokens;
      thoughtTokens += item.stats.thoughtTokens;
      groundingReplies += item.stats.groundingCount;
    }

    return {
      archiveDir: this.rootDir,
      source: "aistudio",
      dirExists: true,
      items,
      totals: {
        conversations: items.length,
        turns,
        tokens,
        thoughtTokens,
        groundingReplies,
      },
    };
  }

  async getConversation(id: string): Promise<ConversationDetail | null> {
    const filename = decodeConversationId(id);
    if (!filename) return null;
    const allMeta = await this.metaStore.getAll();
    return this.loadFileDetail(filename, allMeta);
  }

  async updateConversationMeta(
    id: string,
    patch: Partial<ConversationMeta>,
  ): Promise<ConversationMeta | null> {
    const filename = decodeConversationId(id);
    if (!filename) return null;
    const fullPath = this.resolveSafeFilePath(filename);
    if (!fullPath) return null;
    try {
      const stat = await fs.promises.stat(fullPath);
      if (!stat.isFile()) return null;
    } catch {
      return null;
    }
    return this.metaStore.updateScoped("aistudio", filename, patch, filename);
  }

  async searchConversations(
    query: string,
    options: SourceSearchOptions = {},
  ): Promise<SearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const { dirExists, filenames } = await this.listCandidateFilenames();
    if (!dirExists) return [];

    const includeThoughts = Boolean(options.includeThoughts);
    const queryLower = trimmed.toLowerCase();
    const allMeta = await this.metaStore.getAll();
    const shouldYield = timeSlice();
    const hits: SearchHit[] = [];

    for (const filename of filenames) {
      if (shouldYield()) await yieldToIO();
      const detail = await this.loadFileDetail(filename, allMeta);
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
        if (shouldYield()) await yieldToIO();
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
}

export const AiStudioSourcePlugin: ArchiveSourcePlugin = {
  id: "aistudio",
  name: "AI Studio",
  title: "AI Studio",
  description: "本地 Google AI Studio 导出对话归档与长文阅读。",
  icon: "aistudio",
  defaultEnabled: true,
  defaultDirHint: "./data/aistudio",
  capabilities: {
    supportsClientFileImport: true,
    supportsGrounding: true,
  },
  resolveDefaultDir(env) {
    const configured =
      env.AISTUDIO_ARCHIVE_DIR?.trim() || env.ARCHIVE_DIR?.trim();
    if (configured) {
      return path.resolve(configured);
    }
    const dataDir = env.ARCHIVE_DATA_DIR?.trim();
    if (dataDir) {
      return path.resolve(dataDir, "data/aistudio");
    }
    return path.resolve(process.cwd(), "data/aistudio");
  },
  createInstance({ rootDir, metaStore }) {
    return new AiStudioArchiveInstance(rootDir, metaStore);
  },
};
