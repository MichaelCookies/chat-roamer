import { IndexRefresh, timeSlice, yieldToIO } from "../index-refresh";
import { sqliteStamp } from "../file-stamp";
import { logActivity } from "../activity";
import { rememberTail, withActivity } from "../../live";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  normalizeMeta,
  parseValidIso,
  toConversationSummary,
} from "../../../shared/markdown-export";
import {
  parseAntigravityFtsFallback,
  parseAntigravityTranscript,
  type AntigravityFtsChunk,
  type AntigravityTranscriptSeed,
} from "../../../shared/providers/antigravity-parser";
import type {
  ArchiveListResponse,
  ConversationDetail,
  ConversationMeta,
  ConversationSummary,
  SearchHit,
  SearchMatch,
} from "../../../shared/types";
import { estimateDetailWeight, LruCache } from "../../lru-cache";
import type { LocalMetaStore } from "../../meta-store";
import type {
  ArchiveSourceInstance,
  ArchiveSourcePlugin,
  DeepLinkResolution,
  SourceSearchOptions,
} from "../types";

interface SqliteStatementLike {
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDbLike {
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface SqliteModuleLike {
  DatabaseSync: new (
    path: string,
    options?: { readOnly?: boolean },
  ) => SqliteDbLike;
}

const require = createRequire(import.meta.url);

function loadSqliteModule(): SqliteModuleLike | null {
  try {
    return require("node:sqlite") as SqliteModuleLike;
  } catch {
    return null;
  }
}

interface ScannedRootDir {
  dir: string;
  defaultChannel: "desktop" | "cli";
  labelPrefix: string;
}

interface AntigravityRecord extends AntigravityTranscriptSeed {
  ftsSources: Array<{ path: string; stamp: string }>;
  transcriptPath?: string;
  mtimeMs: number;
  isFullTranscript: boolean;
}

interface CachedDetailEntry {
  fingerprint: string;
  fromFts: boolean;
  detail: ConversationDetail;
}

// 正常日志的缓存与其他会话写入的 WAL 解耦，回退记录才纳入数据库版本。
function recordStamp(record: AntigravityRecord, fromFts: boolean) {
  const { ftsSources, ...fields } = record;
  return JSON.stringify(fromFts ? record : fields);
}

interface AntigravityIndexSnapshot {
  dirExists: boolean;
  recordsById: Map<string, AntigravityRecord>;
  summaries: ConversationSummary[];
  builtAt: number;
}

function isInsideRoot(rootDir: string, targetPath: string): boolean {
  const base = path.resolve(rootDir);
  const target = path.resolve(targetPath);
  const normBase = process.platform === "win32" ? base.toLowerCase() : base;
  const normTarget = process.platform === "win32" ? target.toLowerCase() : target;
  return normTarget === normBase || normTarget.startsWith(normBase + path.sep);
}

const UUID_LINK_RE =
  /^(?:conversation:\/\/|antigravity:\/\/conversations?\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#].*)?$/i;

function isCliSource(source?: string, appDataDir?: string): boolean {
  return Boolean(
    (source && /cli/i.test(source)) ||
      (appDataDir && /antigravity-cli/i.test(appDataDir)),
  );
}

function parseWorkspaceUris(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string" && Boolean(v.trim()));
  }
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (v): v is string => typeof v === "string" && Boolean(v.trim()),
        );
      }
    } catch {
      // fall through
    }
  }
  return trimmed
    .split(/[\r\n,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function readStringField(
  row: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = row[key];
  return typeof val === "string" && val.trim() ? val.trim() : undefined;
}

function readNumberField(
  row: Record<string, unknown>,
  key: string,
): number | undefined {
  const val = row[key];
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim()) {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function normalizeTimestampField(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  if (typeof raw === "string") {
    return parseValidIso(raw);
  }
  return undefined;
}

function stripSummaryMeta(summary: ConversationSummary): ConversationSummary {
  return {
    ...summary,
    meta: normalizeMeta(undefined),
  };
}

function extractSnippet(text: string, needleLower: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const idx = normalized.toLowerCase().indexOf(needleLower);
  if (idx < 0) {
    return normalized.length <= 160
      ? normalized
      : `${normalized.slice(0, 158)}…`;
  }
  const start = Math.max(0, idx - 48);
  const end = Math.min(normalized.length, idx + needleLower.length + 112);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < normalized.length ? "…" : "";
  return `${prefix}${normalized.slice(start, end)}${suffix}`;
}

function readDbSummaries(dbPath: string, onlyId?: string): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  if (!fs.existsSync(dbPath)) return map;
  const sqlite = loadSqliteModule();
  if (!sqlite) return map;

  let db: SqliteDbLike | null = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = onlyId
      ? db.prepare("SELECT * FROM conversation_summaries WHERE conversation_id = ?").all(onlyId)
      : db.prepare("SELECT * FROM conversation_summaries").all();
    for (const row of rows) {
      const id = readStringField(row, "conversation_id");
      if (id) map.set(id, row);
    }
  } catch {
    // 忽略被占用的锁或版本差异
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
  return map;
}

function readFtsChunks(
  dbPath: string | undefined,
  conversationId: string,
): AntigravityFtsChunk[] {
  if (!dbPath || !fs.existsSync(dbPath)) return [];
  const sqlite = loadSqliteModule();
  if (!sqlite) return [];

  let db: SqliteDbLike | null = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT user_body, agent_body FROM conversations_fts WHERE conversation_id = ?",
      )
      .all(conversationId);
    return rows.map((r) => ({
      userBody: typeof r.user_body === "string" ? r.user_body : undefined,
      agentBody: typeof r.agent_body === "string" ? r.agent_body : undefined,
    }));
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

export class AntigravityArchiveInstance implements ArchiveSourceInstance {
  readonly sourceId = "antigravity" as const;

  private rootDir: string;
  private readonly metaStore: LocalMetaStore;
  private readonly detailCache = new LruCache<string, CachedDetailEntry>({
    maxEntries: 200,
    maxWeightBytes: 64 * 1024 * 1024,
  });
  private readonly index = new IndexRefresh<AntigravityIndexSnapshot>();
  private readonly summaryCache = new Map<string, { fingerprint: string; fromFts: boolean; summary: ConversationSummary }>();

  constructor(rootDir: string, metaStore: LocalMetaStore) {
    this.rootDir = path.resolve(rootDir);
    this.metaStore = metaStore;
  }

  getRootDir(): string {
    return this.rootDir;
  }

  async setRootDir(nextDir: string): Promise<ArchiveListResponse> {
    this.rootDir = path.resolve(nextDir);
    this.detailCache.clear();
    this.summaryCache.clear();
    this.index.reset();
    return this.listConversations({ refresh: true });
  }

  private getMetaKey(id: string): string {
    return `${this.sourceId}:${id}`;
  }

  private resolveMeta(
    id: string,
    allMeta: Record<string, ConversationMeta>,
  ): ConversationMeta {
    return normalizeMeta(allMeta[this.getMetaKey(id)] ?? allMeta[id]);
  }

  private collectScannedRoots(): ScannedRootDir[] {
    const roots: ScannedRootDir[] = [];
    const baseName = path.basename(this.rootDir).toLowerCase();
    const isCliRoot = baseName === "antigravity-cli";

    if (fs.existsSync(this.rootDir)) {
      roots.push({
        dir: this.rootDir,
        defaultChannel: isCliRoot ? "cli" : "desktop",
        labelPrefix: isCliRoot ? "antigravity-cli" : "antigravity",
      });
    }

    if (baseName === "antigravity") {
      const siblingCli = path.join(path.dirname(this.rootDir), "antigravity-cli");
      if (fs.existsSync(siblingCli)) {
        roots.push({
          dir: siblingCli,
          defaultChannel: "cli",
          labelPrefix: "antigravity-cli",
        });
      }
    }

    return roots;
  }

  private scanAllRecords() {
    return this.scanRecords();
  }

  private async scanRecords(onlyId?: string): Promise<{
    dirExists: boolean;
    recordsById: Map<string, AntigravityRecord>;
  }> {
    const shouldYield = timeSlice();
    const roots = this.collectScannedRoots();
    if (roots.length === 0) {
      return { dirExists: false, recordsById: new Map() };
    }

    const recordsById = new Map<string, AntigravityRecord>();

    for (const root of roots) {
      const dbPath = path.join(root.dir, "conversation_summaries.db");
      const dbRows = readDbSummaries(dbPath, onlyId);
      const dbExists = fs.existsSync(dbPath);
      const dbStamp = dbExists ? sqliteStamp(dbPath) : undefined;
      const brainDir = path.join(root.dir, "brain");

      const transcriptFiles = new Map<
        string,
        {
          transcriptPath: string;
          relativeFilename: string;
          sizeBytes: number;
          mtimeMs: number;
          updatedAt: string;
          isFull: boolean;
        }
      >();

      if (fs.existsSync(brainDir)) {
        try {
          const ids = onlyId ? [onlyId] : (await fs.promises.readdir(brainDir, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
          for (const convId of ids) {
            if (shouldYield()) await yieldToIO();
            const logsDir = path.join(brainDir, convId, ".system_generated", "logs");
            const fullCandidate = path.join(logsDir, "transcript_full.jsonl");
            const compactCandidate = path.join(logsDir, "transcript.jsonl");
            let chosenPath: string | null = null;
            let isFull = false;

            if (fs.existsSync(fullCandidate)) {
              chosenPath = fullCandidate;
              isFull = true;
            } else if (fs.existsSync(compactCandidate)) {
              chosenPath = compactCandidate;
              isFull = false;
            }

            if (chosenPath && isInsideRoot(root.dir, chosenPath)) {
              try {
                // 单篇直达不经过 readdir，不能让目录联接将日志重定向到来源之外。
                if (onlyId && !isInsideRoot(await fs.promises.realpath(root.dir), await fs.promises.realpath(chosenPath))) continue;
                const stat = await fs.promises.stat(chosenPath);
                if (stat.isFile() && stat.size > 0 && stat.size <= 64 * 1024 * 1024) {
                  transcriptFiles.set(convId, {
                    transcriptPath: chosenPath,
                    relativeFilename: path
                      .relative(path.dirname(root.dir), chosenPath)
                      .replace(/\\/g, "/"),
                    sizeBytes: stat.size,
                    mtimeMs: stat.mtimeMs,
                    updatedAt: stat.mtime.toISOString(),
                    isFull,
                  });
                }
              } catch {
                // ignore unreadable file
              }
            }
          }
        } catch {
          // ignore brain scan error
        }
      }

      const ids = new Set<string>([
        ...dbRows.keys(),
        ...transcriptFiles.keys(),
      ]);

      for (const id of ids) {
        if (shouldYield()) await yieldToIO();
        const row = dbRows.get(id);
        const fileInfo = transcriptFiles.get(id);

        const sourceStr = row ? readStringField(row, "source") : undefined;
        const appDataDir = row ? readStringField(row, "app_data_dir") : undefined;
        const isCli =
          root.defaultChannel === "cli" || isCliSource(sourceStr, appDataDir);
        const lastModifiedIso = row
          ? normalizeTimestampField(row.last_modified_time)
          : undefined;
        const lastUserIso = row
          ? normalizeTimestampField(row.last_user_input_time)
          : undefined;
        const updatedAt =
          fileInfo?.updatedAt ||
          lastModifiedIso ||
          lastUserIso ||
          new Date(0).toISOString();

        const nextRecord: AntigravityRecord = {
          id,
          filename:
            fileInfo?.relativeFilename ||
            `${root.labelPrefix}/conversation_summaries.db#${id}`,
          sizeBytes: fileInfo?.sizeBytes ?? 0,
          updatedAt,
          title: row ? readStringField(row, "title") : undefined,
          preview: row ? readStringField(row, "preview") : undefined,
          stepCount: row ? readNumberField(row, "step_count") : undefined,
          lastModifiedTime: lastModifiedIso,
          workspaceUris: row ? parseWorkspaceUris(row.workspace_uris) : undefined,
          source: sourceStr,
          agentName: row ? readStringField(row, "agent_name") : undefined,
          parentConversationId: row
            ? readStringField(row, "parent_conversation_id")
            : undefined,
          nestingDepth: row ? readNumberField(row, "nesting_depth") : undefined,
          lastUserInputTime: lastUserIso,
          clientChannel: isCli ? "cli" : "desktop",
          appDataDir: appDataDir || root.labelPrefix,
          ftsSources: dbStamp ? [{ path: dbPath, stamp: dbStamp }] : [],
          transcriptPath: fileInfo?.transcriptPath,
          mtimeMs: fileInfo?.mtimeMs ?? 0,
          isFullTranscript: fileInfo?.isFull ?? false,
        };

        const existing = recordsById.get(id);
        if (!existing) {
          recordsById.set(id, nextRecord);
          continue;
        }

        // 合并 IDE 与 sibling antigravity-cli 中重复出现的会话（如 cli-source 会话）
        const preferNextTranscript =
          Boolean(nextRecord.transcriptPath) &&
          (!existing.transcriptPath ||
            (nextRecord.isFullTranscript && !existing.isFullTranscript) ||
            nextRecord.mtimeMs > existing.mtimeMs);

        const preferNextMeta =
          (nextRecord.stepCount ?? 0) > (existing.stepCount ?? 0) ||
          nextRecord.updatedAt > existing.updatedAt;

        const mergedClientChannel: "desktop" | "cli" =
          existing.clientChannel === "cli" || nextRecord.clientChannel === "cli"
            ? "cli"
            : "desktop";

        recordsById.set(id, {
          id,
          filename: preferNextTranscript ? nextRecord.filename : existing.filename,
          sizeBytes: preferNextTranscript ? nextRecord.sizeBytes : existing.sizeBytes,
          updatedAt:
            nextRecord.updatedAt > existing.updatedAt
              ? nextRecord.updatedAt
              : existing.updatedAt,
          title:
            (preferNextMeta ? nextRecord.title : existing.title) ||
            existing.title ||
            nextRecord.title,
          preview:
            (preferNextMeta ? nextRecord.preview : existing.preview) ||
            existing.preview ||
            nextRecord.preview,
          stepCount: Math.max(existing.stepCount ?? 0, nextRecord.stepCount ?? 0) || undefined,
          lastModifiedTime:
            (preferNextMeta ? nextRecord.lastModifiedTime : existing.lastModifiedTime) ||
            existing.lastModifiedTime ||
            nextRecord.lastModifiedTime,
          workspaceUris:
            (existing.workspaceUris && existing.workspaceUris.length > 0
              ? existing.workspaceUris
              : nextRecord.workspaceUris) || undefined,
          source: existing.source || nextRecord.source,
          agentName: existing.agentName || nextRecord.agentName,
          parentConversationId:
            existing.parentConversationId || nextRecord.parentConversationId,
          nestingDepth: existing.nestingDepth ?? nextRecord.nestingDepth,
          lastUserInputTime:
            existing.lastUserInputTime || nextRecord.lastUserInputTime,
          clientChannel: mergedClientChannel,
          appDataDir: existing.appDataDir || nextRecord.appDataDir,
          ftsSources: preferNextMeta
            ? [...nextRecord.ftsSources, ...existing.ftsSources]
            : [...existing.ftsSources, ...nextRecord.ftsSources],
          transcriptPath: preferNextTranscript
            ? nextRecord.transcriptPath
            : existing.transcriptPath,
          mtimeMs: preferNextTranscript ? nextRecord.mtimeMs : existing.mtimeMs,
          isFullTranscript: preferNextTranscript
            ? nextRecord.isFullTranscript
            : existing.isFullTranscript,
        });
      }
    }

    return { dirExists: true, recordsById };
  }

  private async loadRecordDetail(
    record: AntigravityRecord,
    allMeta: Record<string, ConversationMeta>,
  ): Promise<CachedDetailEntry | null> {
    const generation = this.index.generation;
    const meta = this.resolveMeta(record.id, allMeta);
    const cached = this.detailCache.get(record.id);
    if (cached && cached.fingerprint === recordStamp(record, cached.fromFts)) {
      return { ...cached, detail: { ...withActivity(cached.detail), meta } };
    }

    let parsed: ConversationDetail | null = null;
    if (record.transcriptPath) {
      try {
        const rawText = await fs.promises.readFile(record.transcriptPath, "utf-8");
        parsed = parseAntigravityTranscript(rawText, record, meta);
        if (parsed) rememberTail(parsed, rawText.trimEnd().split(/\r?\n/), record.mtimeMs);
      } catch {
        parsed = null;
      }
    }

    const fromFts = !parsed;
    if (!parsed) {
      for (const db of record.ftsSources) {
        const ftsChunks = readFtsChunks(db.path, record.id);
        if (!ftsChunks.length) continue;
        parsed = parseAntigravityFtsFallback({ ...record, ftsChunks }, meta);
        if (parsed) break;
      }
      parsed ??= parseAntigravityFtsFallback(record, meta);
    }
    if (!parsed || generation !== this.index.generation) return null;
    const entry = { fingerprint: recordStamp(record, fromFts), fromFts, detail: parsed };
    this.detailCache.set(record.id, entry, estimateDetailWeight(parsed));
    return { ...entry, detail: withActivity(parsed) };
  }

  private async ensureIndex(force = false): Promise<AntigravityIndexSnapshot> {
    const previous = this.index.snapshot;
    if (!force && previous && Date.now() - previous.builtAt < 3500) return previous;
    return this.index.load(force, async (generation) => {
      const { dirExists, recordsById } = await this.scanAllRecords();
      const summaries: ConversationSummary[] = [];
      const shouldYield = timeSlice();
      for (const record of recordsById.values()) {
        if (shouldYield()) await yieldToIO();
        if (generation !== this.index.generation) break;
        const cached = this.summaryCache.get(record.id);
        if (cached && cached.fingerprint === recordStamp(record, cached.fromFts)) {
          summaries.push(cached.summary);
          continue;
        }
        const entry = await this.loadRecordDetail(record, {});
        if (entry && generation === this.index.generation) {
          const summary = stripSummaryMeta(toConversationSummary(entry.detail));
          this.summaryCache.set(record.id, { fingerprint: entry.fingerprint, fromFts: entry.fromFts, summary });
          summaries.push(summary);
        }
      }
      if (generation === this.index.generation) {
        for (const id of this.summaryCache.keys()) {
          if (!recordsById.has(id)) {
            this.summaryCache.delete(id);
            this.detailCache.delete(id);
          }
        }
      }
      return { dirExists, recordsById, summaries, builtAt: Date.now() };
    });
  }

  async listConversations(
    options: { refresh?: boolean; live?: boolean } = {},
  ): Promise<ArchiveListResponse> {
    const emptyLive = options.live && this.index.snapshot?.summaries.length === 0;
    const snapshot = await this.ensureIndex(Boolean(options.refresh || emptyLive));
    if (!snapshot.dirExists) {
      return {
        archiveDir: this.rootDir,
        source: this.sourceId,
        dirExists: false,
        items: [],
        counts: {
          active: 0,
          archived: 0,
          internal: 0,
          cli: 0,
        },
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
    const shouldYield = timeSlice();
    const items: ConversationSummary[] = [];
    for (const item of snapshot.summaries) {
      if (shouldYield()) await yieldToIO();
      items.push({ ...item, meta: this.resolveMeta(item.id, allMeta) });
    }

    items.sort((a, b) => {
      if (a.meta.starred !== b.meta.starred) {
        return a.meta.starred ? -1 : 1;
      }
      const tA = a.endedAt || a.updatedAt;
      const tB = b.endedAt || b.updatedAt;
      return tB.localeCompare(tA);
    });

    const userItems = items.filter((it) => !it.threadKind || it.threadKind === "user");
    const internalItems = items.filter(
      (it) => it.threadKind && it.threadKind !== "user",
    );
    const archivedItems = userItems.filter((it) => it.archived);
    const activeItems = userItems.filter((it) => !it.archived);
    const cliItems = userItems.filter((it) => it.clientChannel === "cli");

    let turns = 0;
    let tokens = 0;
    let thoughtTokens = 0;
    let groundingReplies = 0;
    for (const item of activeItems) {
      if (shouldYield()) await yieldToIO();
      turns += item.stats.turnCount;
      tokens += item.stats.totalTokens;
      thoughtTokens += item.stats.thoughtTokens;
      groundingReplies += item.stats.groundingCount;
    }

    return {
      archiveDir: this.rootDir,
      source: this.sourceId,
      dirExists: true,
      items,
      counts: {
        active: activeItems.length,
        archived: archivedItems.length,
        internal: internalItems.length,
        cli: cliItems.length,
      },
      totals: {
        conversations: activeItems.length,
        turns,
        tokens,
        thoughtTokens,
        groundingReplies,
      },
    };
  }

  async probeActivity(item: ConversationSummary) {
    const record = this.index.snapshot?.recordsById.get(item.id);
    if (!record?.transcriptPath) return { activityState: "idle" as const, lastActivityAt: item.updatedAt };
    return logActivity(item, record.transcriptPath, () => this.getConversation(item.id));
  }

  async getConversation(id: string, _options: { live?: boolean } = {}): Promise<ConversationDetail | null> {
    id = id.trim().match(UUID_LINK_RE)?.[1]?.toLowerCase() ?? id;
    if (!/^[a-z0-9_-][a-z0-9_.-]*$/i.test(id)) return null;
    const generation = this.index.generation;
    const [{ recordsById }, allMeta] = await Promise.all([this.scanRecords(id), this.metaStore.getAll()]);
    if (generation !== this.index.generation) return null;
    const record = recordsById.get(id);
    if (record) return (await this.loadRecordDetail(record, allMeta))?.detail ?? null;
    // 旧版本可能只保留 FTS 文本，既无日志也没有对应的摘要行。
    for (const root of this.collectScannedRoots()) {
      const ftsChunks = readFtsChunks(path.join(root.dir, "conversation_summaries.db"), id);
      if (!ftsChunks.length) continue;
      const detail = parseAntigravityFtsFallback({
        id, filename: `${root.labelPrefix}/conversation_summaries.db#${id}`,
        sizeBytes: 0, updatedAt: new Date(0).toISOString(), clientChannel: root.defaultChannel, ftsChunks,
      }, this.resolveMeta(id, allMeta));
      if (detail) return withActivity(detail);
    }
    return null;
  }

  async updateConversationMeta(
    id: string,
    patch: Partial<ConversationMeta>,
  ): Promise<ConversationMeta | null> {
    let snapshot = await this.ensureIndex(false);
    if (!snapshot.recordsById.has(id)) {
      snapshot = await this.ensureIndex(true);
      if (!snapshot.recordsById.has(id)) {
        return null;
      }
    }
    return this.metaStore.updateScoped(this.sourceId, id, patch);
  }

  async searchConversations(
    query: string,
    options: SourceSearchOptions = {},
  ): Promise<SearchHit[]> {
    const needle = query.trim();
    if (!needle) return [];
    const needleLower = needle.toLowerCase();
    const includeThoughts = Boolean(options.includeThoughts);
    const includeArchived = options.includeArchived !== false;
    const includeInternal = Boolean(options.includeInternal);

    const listRes = await this.listConversations({ refresh: false });
    const snapshot = await this.ensureIndex(false);
    const shouldYield = timeSlice();
    const hits: SearchHit[] = [];

    for (const item of listRes.items) {
      if (shouldYield()) await yieldToIO();
      if (!includeArchived && item.archived) continue;
      if (!includeInternal && item.threadKind && item.threadKind !== "user") {
        continue;
      }

      const matches: SearchMatch[] = [];
      let totalMatches = 0;

      if (item.title.toLowerCase().includes(needleLower)) {
        totalMatches += 1;
        matches.push({
          messageId: "msg-1",
          turnNumber: 1,
          role: "user",
          inThought: false,
          snippet: item.title,
        });
      }

      if (item.meta.note && item.meta.note.toLowerCase().includes(needleLower)) {
        totalMatches += 1;
        if (matches.length < 5) {
          matches.push({
            messageId: "msg-1",
            turnNumber: 1,
            role: "user",
            inThought: false,
            snippet: extractSnippet(item.meta.note, needleLower),
          });
        }
      }

      const record = snapshot.recordsById.get(item.id);
      if (record) {
        const detail = (await this.loadRecordDetail(record, {}))?.detail;
        if (detail) {
          for (const msg of detail.messages) {
            if (shouldYield()) await yieldToIO();
            if (msg.text && msg.text.toLowerCase().includes(needleLower)) {
              totalMatches += 1;
              if (matches.length < 5) {
                matches.push({
                  messageId: msg.id,
                  turnNumber: msg.turnNumber,
                  role: msg.role,
                  inThought: false,
                  snippet: extractSnippet(msg.text, needleLower),
                });
              }
            }
            if (
              includeThoughts &&
              msg.thought?.text &&
              msg.thought.text.toLowerCase().includes(needleLower)
            ) {
              totalMatches += 1;
              if (matches.length < 5) {
                matches.push({
                  messageId: msg.id,
                  turnNumber: msg.turnNumber,
                  role: "model",
                  inThought: true,
                  snippet: extractSnippet(msg.thought.text, needleLower),
                });
              }
            }
            if (msg.toolCalls) {
              for (const tool of msg.toolCalls) {
                if (shouldYield()) await yieldToIO();
                const toolText =
                  [tool.title, tool.input, tool.output]
                    .filter(Boolean)
                    .find((txt) => txt!.toLowerCase().includes(needleLower)) || "";
                if (!toolText) continue;
                totalMatches += 1;
                if (matches.length < 5) {
                  matches.push({
                    messageId: msg.id,
                    turnNumber: msg.turnNumber,
                    role: "model",
                    inThought: false,
                    snippet: extractSnippet(toolText, needleLower),
                  });
                }
              }
            }
          }
        }
      }

      if (totalMatches > 0) {
        hits.push({
          conversationId: item.id,
          source: this.sourceId,
          title: item.title,
          modelLabel: item.modelLabel,
          updatedAt: item.endedAt || item.updatedAt,
          archived: item.archived,
          cwd: item.cwd,
          clientChannel: item.clientChannel,
          clientChannelLabel: item.clientChannelLabel,
          totalMatches,
          matches,
        });
      }
    }

    hits.sort((a, b) => b.totalMatches - a.totalMatches);
    return hits;
  }

  async resolveDeepLink(rawInput: string): Promise<DeepLinkResolution> {
    const trimmed = rawInput.trim();
    const match = trimmed.match(UUID_LINK_RE);
    if (!match?.[1]) {
      return { id: null, exists: false };
    }
    const id = match[1];
    let snapshot = await this.ensureIndex(false);
    if (!snapshot.recordsById.has(id)) {
      snapshot = await this.ensureIndex(true);
    }
    const summary = snapshot.summaries.find((s) => s.id === id);
    if (summary) {
      return {
        id,
        exists: true,
        archived: summary.archived,
        title: summary.title,
      };
    }
    return { id, exists: false };
  }
}

export const AntigravitySourcePlugin: ArchiveSourcePlugin = {
  id: "antigravity",
  name: "Antigravity",
  title: "Antigravity",
  description: "本地 Antigravity IDE 与 CLI 会话记录。",
  icon: "antigravity",
  defaultEnabled: true,
  defaultDirHint: "~/.gemini/antigravity",
  capabilities: {
    supportsDeepLink: true,
    deepLinkPlaceholder:
      "例如：conversation://8903c5fa-a8e5-4e70-85cd-2069fb74d28e",
    deepLinkPrefixes: [
      "conversation://",
      "antigravity://conversations/",
      "antigravity://conversation/",
    ],
    acceptsUuidDeepLink: true,
    supportsInternalScope: true,
    supportsCliScope: true,
    cliScopeLabel: "包含 CLI 会话",
    supportsWorkspaceCwd: true,
    supportsToolCalls: true,
  },
  resolveDefaultDir(env: NodeJS.ProcessEnv): string {
    const override = env.AGY_DIR?.trim() || env.ANTIGRAVITY_DIR?.trim();
    if (override) {
      return path.resolve(override);
    }
    const home = env.USERPROFILE || env.HOME || os.homedir();
    return path.join(home, ".gemini", "antigravity");
  },
  createInstance({ rootDir, metaStore }) {
    return new AntigravityArchiveInstance(rootDir, metaStore);
  },
};
