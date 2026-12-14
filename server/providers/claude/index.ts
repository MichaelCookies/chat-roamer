import { IndexRefresh, timeSlice, yieldToIO } from "../index-refresh";
import { logActivity } from "../activity";
import { rememberTail, withActivity } from "../../live";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  normalizeMeta,
  toConversationSummary,
} from "../../../shared/markdown-export";
import { parseClaudeJsonl } from "../../../shared/providers/claude-parser";
import type {
  ArchiveListResponse,
  ConversationDetail,
  ConversationMeta,
  ConversationSummary,
  SearchHit,
  SearchMatch,
  ThreadKind,
} from "../../../shared/types";
import { estimateDetailWeight, LruCache } from "../../lru-cache";
import { LocalMetaStore } from "../../meta-store";
import type {
  ArchiveSourceInstance,
  ArchiveSourcePlugin,
  DeepLinkResolution,
  SourceSearchOptions,
} from "../types";

const UUID_RE =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const INDEX_HARD_TTL_MS = 2_000;
const INDEX_SOFT_TTL_MS = 10_000;

interface ClaudeSessionFileInfo {
  id: string;
  filePath: string;
  filename: string;
  projectSlug: string;
  sizeBytes: number;
  mtimeMs: number;
  customTitle?: string;
  isSubagent: boolean;
  parentSessionId?: string;
}

interface CachedClaudeSummary {
  fingerprint: string;
  summary: Omit<ConversationSummary, "meta">;
}

interface CachedDetailEntry {
  fingerprint: string;
  detail: ConversationDetail;
}

interface ClaudeIndexSnapshot {
  builtAt: number;
  dirExists: boolean;
  projectsDirMtimeMs: number;
  filesById: Map<string, ClaudeSessionFileInfo>;
  baseSummaries: Map<string, Omit<ConversationSummary, "meta">>;
}

function sessionStamp(info: ClaudeSessionFileInfo) {
  return JSON.stringify([info.filePath, info.mtimeMs, info.sizeBytes, info.customTitle]);
}

function metaKey(sessionId: string): string {
  return `claude:${sessionId}`;
}

function stripMeta(
  summary: ConversationSummary,
): Omit<ConversationSummary, "meta"> {
  const { meta: _meta, ...rest } = summary;
  return rest;
}

function buildSnippet(text: string, queryLower: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const idx = flat.toLowerCase().indexOf(queryLower);
  if (idx < 0) return flat.slice(0, 140);
  const start = Math.max(0, idx - 46);
  const end = Math.min(flat.length, idx + queryLower.length + 74);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

function readCustomTitleFile(sessionDir: string): string | undefined {
  const titlePath = path.join(sessionDir, "custom-title.json");
  try {
    if (!fs.existsSync(titlePath)) return undefined;
    const raw = JSON.parse(fs.readFileSync(titlePath, "utf-8")) as {
      customTitle?: unknown;
    };
    return typeof raw.customTitle === "string" && raw.customTitle.trim()
      ? raw.customTitle.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

export class ClaudeArchiveInstance implements ArchiveSourceInstance {
  readonly sourceId = "claude";
  private rootDir: string;
  private readonly metaStore: LocalMetaStore;
  private summaryCache = new Map<string, CachedClaudeSummary>();
  private detailCache = new LruCache<string, CachedDetailEntry>({
    maxEntries: 24,
    maxWeightBytes: 64 * 1024 * 1024,
  });
  private readonly index = new IndexRefresh<ClaudeIndexSnapshot>();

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
    this.index.reset();
    return this.listConversations({ refresh: true });
  }

  private resolveSessionId(idOrUri: string): string | null {
    const cleaned = decodeURIComponent(idOrUri)
      .trim()
      .replace(/^claude:\/\/sessions?\//i, "")
      .replace(/^claude:/i, "");
    if (/^[A-Za-z0-9._-]+$/.test(cleaned)) {
      return cleaned.toLowerCase();
    }
    const uuidMatch = cleaned.match(UUID_RE);
    return uuidMatch ? uuidMatch[1].toLowerCase() : null;
  }

  private async scanSessionFiles(onlyId?: string): Promise<{
    dirExists: boolean;
    projectsDirMtimeMs: number;
    filesById: Map<string, ClaudeSessionFileInfo>;
  }> {
    const shouldYield = timeSlice();
    const projectsRoot = path.join(this.rootDir, "projects");
    const rootExists = fs.existsSync(this.rootDir);
    if (!rootExists || !fs.existsSync(projectsRoot)) {
      return {
        dirExists: rootExists,
        projectsDirMtimeMs: -1,
        filesById: new Map(),
      };
    }

    let projectsStat: fs.Stats;
    try {
      projectsStat = await fs.promises.stat(projectsRoot);
    } catch {
      return {
        dirExists: false,
        projectsDirMtimeMs: -1,
        filesById: new Map(),
      };
    }

    const filesById = new Map<string, ClaudeSessionFileInfo>();
    const projectDirs = await fs.promises.readdir(projectsRoot, {
      withFileTypes: true,
    });

    for (const projEntry of projectDirs) {
      if (shouldYield()) await yieldToIO();
      if (!projEntry.isDirectory()) continue;
      const projPath = path.join(projectsRoot, projEntry.name);
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(projPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (shouldYield()) await yieldToIO();
        if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          const baseId = entry.name.slice(0, -".jsonl".length).toLowerCase();
          if (onlyId && baseId !== onlyId) continue;
          const fullPath = path.join(projPath, entry.name);
          try {
            const st = await fs.promises.stat(fullPath);
            if (!st.isFile() || st.size === 0 || st.size > 64 * 1024 * 1024) {
              continue;
            }
            const customTitle = readCustomTitleFile(path.join(projPath, baseId));
            filesById.set(baseId, {
              id: baseId,
              filePath: fullPath,
              filename: `${projEntry.name}/${entry.name}`,
              projectSlug: projEntry.name,
              sizeBytes: st.size,
              mtimeMs: st.mtimeMs,
              customTitle,
              isSubagent: false,
            });
          } catch {
            // ignore unreadable file
          }
        } else if (entry.isDirectory()) {
          if (onlyId && !onlyId.startsWith(`${entry.name.toLowerCase()}__`)) continue;
          const subagentsDir = path.join(projPath, entry.name, "subagents");
          if (!fs.existsSync(subagentsDir)) continue;
          let subEntries: fs.Dirent[];
          try {
            subEntries = await fs.promises.readdir(subagentsDir, {
              withFileTypes: true,
            });
          } catch {
            continue;
          }
          for (const sub of subEntries) {
            if (shouldYield()) await yieldToIO();
            if (!sub.isFile() || !sub.name.endsWith(".jsonl")) continue;
            const subStem = sub.name.slice(0, -".jsonl".length).toLowerCase();
            const subId = `${entry.name.toLowerCase()}__${subStem}`;
            if (onlyId && subId !== onlyId) continue;
            const fullPath = path.join(subagentsDir, sub.name);
            try {
              const st = await fs.promises.stat(fullPath);
              if (!st.isFile() || st.size === 0 || st.size > 64 * 1024 * 1024) {
                continue;
              }
              filesById.set(subId, {
                id: subId,
                filePath: fullPath,
                filename: `${projEntry.name}/${entry.name}/subagents/${sub.name}`,
                projectSlug: projEntry.name,
                sizeBytes: st.size,
                mtimeMs: st.mtimeMs,
                isSubagent: true,
                parentSessionId: entry.name.toLowerCase(),
              });
            } catch {
              // ignore
            }
          }
        }
      }
    }

    return {
      dirExists: true,
      projectsDirMtimeMs: projectsStat.mtimeMs,
      filesById,
    };
  }

  private async loadParsedDetail(
    info: ClaudeSessionFileInfo,
    allMeta: Record<string, ConversationMeta>,
    forceRefresh = false,
  ): Promise<ConversationDetail | null> {
    const generation = this.index.generation;
    let freshMtime = info.mtimeMs;
    let freshSize = info.sizeBytes;
    try {
      const st = await fs.promises.stat(info.filePath);
      if (!st.isFile() || st.size === 0 || st.size > 64 * 1024 * 1024) return null;
      freshMtime = st.mtimeMs;
      freshSize = st.size;
    } catch {
      if (generation !== this.index.generation) return null;
      this.summaryCache.delete(info.id);
      this.detailCache.delete(info.id);
      return null;
    }

    if (generation !== this.index.generation) return null;
    const fingerprint = sessionStamp({ ...info, mtimeMs: freshMtime, sizeBytes: freshSize });
    const meta = normalizeMeta(allMeta[metaKey(info.id)]);
    if (!forceRefresh) {
      const cached = this.detailCache.get(info.id);
      if (cached?.fingerprint === fingerprint) {
        return {
          ...withActivity(cached.detail),
          meta,
        };
      }
    }

    let rawText: string;
    try {
      rawText = await fs.promises.readFile(info.filePath, "utf-8");
    } catch {
      return null;
    }

    if (generation !== this.index.generation) return null;
    const detail = parseClaudeJsonl(
      rawText,
      {
        id: info.id,
        filename: info.filename,
        sizeBytes: freshSize,
        updatedAt: new Date(freshMtime).toISOString(),
        customTitle: info.customTitle,
        projectSlug: info.projectSlug,
        isSubagent: info.isSubagent,
        parentSessionId: info.parentSessionId,
      },
      meta,
    );
    if (!detail) return null;
    rememberTail(detail, rawText.trimEnd().split(/\r?\n/), freshMtime);

    this.summaryCache.set(info.id, {
      fingerprint,
      summary: stripMeta(toConversationSummary(detail)),
    });
    this.detailCache.set(
      info.id,
      { fingerprint, detail },
      estimateDetailWeight(detail),
    );
    return withActivity(detail);
  }

  private async buildIndexSnapshot(
    forceRefresh = false,
  ): Promise<ClaudeIndexSnapshot> {
    const generation = this.index.generation;
    const shouldYield = timeSlice();
    const { dirExists, projectsDirMtimeMs, filesById } =
      await this.scanSessionFiles();
    if (!dirExists) {
      return {
        builtAt: Date.now(),
        dirExists: false,
        projectsDirMtimeMs: -1,
        filesById: new Map(),
        baseSummaries: new Map(),
      };
    }

    const allMeta = await this.metaStore.getAll();
    const baseSummaries = new Map<string, Omit<ConversationSummary, "meta">>();

    for (const [id, info] of filesById.entries()) {
      if (shouldYield()) await yieldToIO();
      if (generation !== this.index.generation) break;
      if (!forceRefresh) {
        const cached = this.summaryCache.get(id);
        if (cached?.fingerprint === sessionStamp(info)) {
          baseSummaries.set(id, cached.summary);
          continue;
        }
      }
      const detail = await this.loadParsedDetail(info, allMeta, forceRefresh);
      if (detail) {
        baseSummaries.set(id, stripMeta(toConversationSummary(detail)));
      }
    }

    for (const cachedId of this.summaryCache.keys()) {
      if (generation !== this.index.generation) break;
      if (!filesById.has(cachedId)) {
        this.summaryCache.delete(cachedId);
        this.detailCache.delete(cachedId);
      }
    }

    return {
      builtAt: Date.now(),
      dirExists: true,
      projectsDirMtimeMs,
      filesById,
      baseSummaries,
    };
  }

  private async ensureIndex(force = false, reparse = force): Promise<ClaudeIndexSnapshot> {
    if (!force && this.index.snapshot) {
      const age = Date.now() - this.index.snapshot.builtAt;
      if (age < INDEX_HARD_TTL_MS) {
        return this.index.snapshot;
      }
      if (age < INDEX_SOFT_TTL_MS && this.index.snapshot.dirExists) {
        const projectsRoot = path.join(this.rootDir, "projects");
        try {
          const st = fs.statSync(projectsRoot);
          if (st.mtimeMs === this.index.snapshot.projectsDirMtimeMs) {
            return this.index.snapshot;
          }
        } catch {
          // rebuild
        }
      }
    }

    return this.index.load(force, () => this.buildIndexSnapshot(reparse), reparse);
  }

  async listConversations(
    options: { refresh?: boolean; live?: boolean } = {},
  ): Promise<ArchiveListResponse> {
    const emptyLive = options.live && this.index.snapshot?.filesById.size === 0;
    const [snapshot, allMeta] = await Promise.all([
      this.ensureIndex(Boolean(options.refresh || emptyLive), Boolean(options.refresh)),
      this.metaStore.getAll(),
    ]);

    if (!snapshot.dirExists) {
      return {
        archiveDir: this.rootDir,
        source: "claude",
        dirExists: false,
        counts: { active: 0, archived: 0, internal: 0, cli: 0 },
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

    const shouldYield = timeSlice();
    const items: ConversationSummary[] = [];
    for (const [id, base] of snapshot.baseSummaries.entries()) {
      if (shouldYield()) await yieldToIO();
      items.push({
        ...base,
        meta: normalizeMeta(allMeta[metaKey(id)]),
      });
    }

    items.sort((a, b) => {
      if (a.meta.starred !== b.meta.starred) {
        return a.meta.starred ? -1 : 1;
      }
      const ta = a.endedAt || a.updatedAt;
      const tb = b.endedAt || b.updatedAt;
      return tb.localeCompare(ta);
    });

    let active = 0;
    let internal = 0;
    let cli = 0;
    let turns = 0;
    let tokens = 0;
    let thoughtTokens = 0;

    for (const item of items) {
      if (shouldYield()) await yieldToIO();
      const kind: ThreadKind = item.threadKind || "user";
      if (item.clientChannel === "cli" && kind === "user") {
        cli += 1;
      }
      if (kind !== "user") {
        internal += 1;
      } else {
        active += 1;
        turns += item.stats.turnCount;
        tokens += item.stats.totalTokens;
        thoughtTokens += item.stats.thoughtTokens;
      }
    }

    return {
      archiveDir: this.rootDir,
      source: "claude",
      dirExists: true,
      counts: { active, archived: 0, internal, cli },
      items,
      totals: {
        conversations: active,
        turns,
        tokens,
        thoughtTokens,
        groundingReplies: 0,
      },
    };
  }

  async probeActivity(item: ConversationSummary) {
    const info = this.index.snapshot?.filesById.get(item.id);
    if (!info) return this.getConversation(item.id);
    return logActivity(item, info.filePath, () => this.getConversation(item.id));
  }

  async getConversation(idOrUri: string, _options: { live?: boolean } = {}): Promise<ConversationDetail | null> {
    const sessionId = this.resolveSessionId(idOrUri);
    if (!sessionId) return null;
    const generation = this.index.generation;
    let info = this.index.snapshot?.filesById.get(sessionId);
    if (!info || !fs.existsSync(info.filePath)) {
      // 复合 ID 沿用扫描器的命名规则，只对目标文件 stat，不构造其他会话的摘要。
      info = (await this.scanSessionFiles(sessionId)).filesById.get(sessionId);
    } else if (!info.isSubagent) {
      const customTitle = readCustomTitleFile(path.join(path.dirname(info.filePath), sessionId));
      info = { ...info, customTitle };
    }
    const allMeta = await this.metaStore.getAll();
    if (!info || generation !== this.index.generation) return null;
    return this.loadParsedDetail(info, allMeta);
  }

  async updateConversationMeta(
    idOrUri: string,
    patch: Partial<ConversationMeta>,
  ): Promise<ConversationMeta | null> {
    const sessionId = this.resolveSessionId(idOrUri);
    if (!sessionId) return null;
    let snapshot = await this.ensureIndex(false);
    if (!snapshot.filesById.has(sessionId)) {
      snapshot = await this.ensureIndex(true);
    }
    if (!snapshot.filesById.has(sessionId)) return null;
    return this.metaStore.update(metaKey(sessionId), patch);
  }

  async resolveDeepLink(rawInput: string): Promise<DeepLinkResolution> {
    const sessionId = this.resolveSessionId(rawInput);
    if (!sessionId) return { id: null, exists: false };

    let snapshot = await this.ensureIndex(false);
    let base = snapshot.baseSummaries.get(sessionId);
    if (!base) {
      snapshot = await this.ensureIndex(true);
      base = snapshot.baseSummaries.get(sessionId);
    }
    if (!base) {
      return { id: sessionId, exists: false };
    }
    return {
      id: sessionId,
      exists: true,
      archived: false,
      title: base.title,
      threadKind: base.threadKind,
    };
  }

  async searchConversations(
    query: string,
    options: SourceSearchOptions = {},
  ): Promise<SearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const { includeThoughts = false, includeInternal = false } = options;
    const [snapshot, allMeta] = await Promise.all([
      this.ensureIndex(false),
      this.metaStore.getAll(),
    ]);
    if (!snapshot.dirExists) return [];

    const queryLower = trimmed.toLowerCase();
    const shouldYield = timeSlice();
    const hits: SearchHit[] = [];

    for (const [id, info] of snapshot.filesById.entries()) {
      if (shouldYield()) await yieldToIO();
      const base = snapshot.baseSummaries.get(id);
      if (!base) continue;
      if (!includeInternal && base.threadKind && base.threadKind !== "user") {
        continue;
      }
      const detail = await this.loadParsedDetail(info, allMeta, false);
      if (!detail) continue;

      const matches: SearchMatch[] = [];
      let totalMatches = 0;

      const metaHaystack =
        `${detail.title} ${detail.cwd || ""} ${detail.gitBranch || ""} ${detail.meta.tags.join(" ")}`.toLowerCase();
      if (metaHaystack.includes(queryLower)) {
        totalMatches += 1;
        matches.push({
          messageId: detail.messages[0]?.id ?? "msg-1",
          turnNumber: 1,
          role: "user",
          inThought: false,
          snippet: detail.title + (detail.cwd ? ` ${detail.cwd}` : ""),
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
          source: "claude",
          title: detail.title,
          modelLabel: detail.modelLabel,
          updatedAt: detail.updatedAt,
          cwd: detail.cwd,
          clientChannel: detail.clientChannel,
          clientChannelLabel: detail.clientChannelLabel,
          totalMatches,
          matches,
        });
      }
    }

    hits.sort((a, b) => b.totalMatches - a.totalMatches);
    return hits;
  }
}

export const ClaudeSourcePlugin: ArchiveSourcePlugin = {
  id: "claude",
  name: "Claude",
  title: "Claude",
  description: "本地 Claude 桌面端与 CLI 会话归档。",
  icon: "claude",
  defaultEnabled: true,
  defaultDirHint: "~/.claude",
  capabilities: {
    supportsDeepLink: true,
    deepLinkPlaceholder:
      "例如：claude://sessions/1f94ca35-8abe-4ec6-9bed-533ddf1c043a",
    deepLinkPrefixes: ["claude://sessions/", "claude://session/"],
    acceptsUuidDeepLink: true,
    supportsInternalScope: true,
    supportsCliScope: true,
    cliScopeLabel: "包含 CLI 会话",
    supportsWorkspaceCwd: true,
    supportsToolCalls: true,
  },
  resolveDefaultDir(env) {
    const configured = env.CLAUDE_HOME?.trim();
    return configured
      ? path.resolve(configured)
      : path.join(os.homedir(), ".claude");
  },
  createInstance({ rootDir, metaStore }) {
    return new ClaudeArchiveInstance(rootDir, metaStore);
  },
};
