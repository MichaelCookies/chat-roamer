import { createInterface } from "node:readline";
import { IndexRefresh, timeSlice, yieldToIO } from "../index-refresh";
import { fileStamp, sqliteStamp } from "../file-stamp";
import { logActivity } from "../activity";
import { HeaderLimitError, readSegmentHeader } from "./segment-header";
import { rememberTail, withActivity } from "../../live";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decompress } from "fzstd";
import { messageBodyText } from "../../../shared/text-utils";
import { normalizeMeta } from "../../../shared/markdown-export";
import {
  classifyCodexThreadKind,
  extractUuid,
  formatCodexModelLabel,
  parseCodexRolloutEvents,
  parseCodexThreadLink,
  parseRolloutMetaLine,
  stripVerbatimPrefix,
  type CodexSegmentInput,
  type CodexThreadSummarySeed,
} from "../../../shared/providers/codex-parser";
import { cleanCodexPreviewText } from "../../../shared/providers/message-cleaner";
import type {
  ArchiveListResponse,
  ConversationDetail,
  ConversationMeta,
  ConversationStats,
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
import {
  findHighestSqliteFile,
  observeDataVersion,
  readStateDbThreads,
  readThreadHistoryAggregates,
  searchThreadHistorySqlite,
  type StateDbRow,
  type ThreadAggregateCounts,
} from "./sqlite-reader";

const ROLLOUT_FILE_RE =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\.(jsonl(?:\.zst)?)$/i;

const SAFE_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MAX_SEGMENT_CACHE_ENTRIES = 64;
const INDEX_HARD_TTL_MS = 2_000;
const INDEX_RECONCILE_MS = 60_000;

interface SegmentFileInfo {
  filePath: string;
  rootThreadId: string;
  segmentId: string;
  compressed: boolean;
  archived: boolean;
  sizeBytes: number;
  mtimeMs: number;
}

interface CachedBytesEntry {
  mtimeMs: number;
  sizeBytes: number;
  rawBytes: Buffer;
}

interface CachedDetailEntry {
  fingerprint: string;
  detail: ConversationDetail;
}

interface IndexTimestamps {
  stateDb: string;
  historyDb: string;
  sessionIndex: string;
  sessionsDirMtimeMs: number;
  archivedDirMtimeMs: number;
}

interface CodexIndexSnapshot {
  builtAt: number;
  dirExists: boolean;
  timestamps: IndexTimestamps;
  bySegmentId: Map<string, SegmentFileInfo>;
  byRootId: Map<string, SegmentFileInfo[]>;
  sessionIndex: Map<string, { name: string; updatedAt?: string }>;
  stateRows: Map<string, StateDbRow>;
  aggMap: Map<string, ThreadAggregateCounts>;
  baseSummaries: Map<string, Omit<ConversationSummary, "meta">>;
}

function metaKey(threadId: string): string {
  return `codex:${threadId}`;
}

function normalizeEpochIso(raw: unknown): string | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return undefined;
  }
  const ms = raw > 1e12 ? raw : raw * 1000;
  return new Date(ms).toISOString();
}

function buildSnippet(text: string, queryLower: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const idx = flat.toLowerCase().indexOf(queryLower);
  if (idx < 0) return flat.slice(0, 140);
  const start = Math.max(0, idx - 46);
  const end = Math.min(flat.length, idx + queryLower.length + 74);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

// SQLite 摘要可能在包装头中途截断。优先使用完整的首条消息，详情还可回退到日志正文。
function cleanCodexSummary(raw: string): string {
  const cleaned = cleanCodexPreviewText(raw);
  return /^(?:# Response annotations:|<response-annotations>)/i.test(cleaned) ? "" : cleaned;
}

function extractFirstLineTitle(raw?: string | null): string {
  if (!raw) return "";
  const first = cleanCodexSummary(raw)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!first) return "";
  return first.length <= 90 ? first : `${first.slice(0, 88)}…`;
}

function statMtimeMs(targetPath: string | null): number {
  if (!targetPath) return -1;
  try {
    return fs.statSync(targetPath).mtimeMs;
  } catch {
    return -1;
  }
}

function timestampsEqual(a: IndexTimestamps, b: IndexTimestamps): boolean {
  return (
    a.stateDb === b.stateDb &&
    a.historyDb === b.historyDb &&
    a.sessionIndex === b.sessionIndex &&
    a.sessionsDirMtimeMs === b.sessionsDirMtimeMs &&
    a.archivedDirMtimeMs === b.archivedDirMtimeMs
  );
}

function threadKindLabelFor(kind: ThreadKind): string | undefined {
  if (kind === "guardian") return "Guardian 审查";
  if (kind === "subagent") return "子代理";
  return undefined;
}

export class CodexArchiveInstance implements ArchiveSourceInstance {
  readonly sourceId = "codex";
  private rootDir: string;
  private readonly metaStore: LocalMetaStore;
  private segmentBytesCache = new LruCache<string, CachedBytesEntry>({
    maxEntries: MAX_SEGMENT_CACHE_ENTRIES,
    maxWeightBytes: 48 * 1024 * 1024,
  });
  private detailCache = new LruCache<string, CachedDetailEntry>({
    maxEntries: 24,
    maxWeightBytes: 64 * 1024 * 1024,
  });
  private readonly index = new IndexRefresh<CodexIndexSnapshot>();
  private fileMap: Promise<Map<string, SegmentFileInfo>> | null = null;
  private readonly headerCache = new LruCache<string, {
    stamp: string;
    meta: Awaited<ReturnType<typeof readSegmentHeader>>;
  }>({ maxEntries: 2048 });
  private readonly titleCache = new LruCache<string, {
    stamp: string;
    row?: { name: string; updatedAt?: string };
  }>({ maxEntries: 128 });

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
    this.segmentBytesCache.clear();
    this.detailCache.clear();
    this.headerCache.clear();
    this.titleCache.clear();
    this.fileMap = null;
    this.index.reset();
    return this.listConversations({ refresh: true });
  }

  resolveThreadId(idOrUri: string): string | null {
    const cleaned = decodeURIComponent(idOrUri).trim().replace(/^codex:/i, "");
    return parseCodexThreadLink(cleaned) ?? extractUuid(cleaned);
  }

  private probeTimestamps(): IndexTimestamps {
    return {
      stateDb: sqliteStamp(findHighestSqliteFile(this.rootDir, "state")),
      historyDb: sqliteStamp(findHighestSqliteFile(this.rootDir, "thread_history")),
      sessionIndex: fileStamp(path.join(this.rootDir, "session_index.jsonl")),
      sessionsDirMtimeMs: statMtimeMs(path.join(this.rootDir, "sessions")),
      archivedDirMtimeMs: statMtimeMs(
        path.join(this.rootDir, "archived_sessions"),
      ),
    };
  }

  private async walkRolloutDir(
    dirPath: string,
    archived: boolean,
    bySegmentId: Map<string, SegmentFileInfo>,
    onlyThread?: string,
    namesOnly = false,
  ): Promise<void> {
    const shouldYield = timeSlice();
    if (!fs.existsSync(dirPath)) return;
    const stack: string[] = [dirPath];
    while (stack.length > 0) {
      const current = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (shouldYield()) await yieldToIO();
        const fullPath = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(fullPath);
          continue;
        }
        if (!entry.isFile()) continue;
        const match = entry.name.match(ROLLOUT_FILE_RE);
        if (!match || (onlyThread && match[1].toLowerCase() !== onlyThread)) continue;
        let stat: fs.Stats | undefined;
        try {
          if (!namesOnly) stat = await fs.promises.stat(fullPath);
        } catch {
          continue;
        }
        const rootThreadId = match[1].toLowerCase();
        const segmentId = (match[2] || match[1]).toLowerCase();
        const compressed = match[3].toLowerCase().endsWith(".zst");

        const existing = bySegmentId.get(segmentId);
        if (existing && !existing.compressed && compressed) {
          continue;
        }
        bySegmentId.set(segmentId, {
          filePath: fullPath,
          rootThreadId,
          segmentId,
          compressed,
          archived: archived || existing?.archived === true,
          sizeBytes: stat?.size ?? 0,
          mtimeMs: stat?.mtimeMs ?? 0,
        });
      }
    }
  }

  private async scanRolloutFiles(onlyThread?: string): Promise<{
    bySegmentId: Map<string, SegmentFileInfo>;
    byRootId: Map<string, SegmentFileInfo[]>;
  }> {
    const rootDir = this.rootDir;
    const bySegmentId = new Map<string, SegmentFileInfo>();
    const byRootId = new Map<string, SegmentFileInfo[]>();

    await this.walkRolloutDir(
      path.join(rootDir, "sessions"),
      false,
      bySegmentId,
      onlyThread,
    );
    await this.walkRolloutDir(
      path.join(rootDir, "archived_sessions"),
      true,
      bySegmentId,
      onlyThread,
    );

    const shouldYield = timeSlice();
    for (const seg of bySegmentId.values()) {
      if (shouldYield()) await yieldToIO();
      const arr = byRootId.get(seg.rootThreadId) ?? [];
      arr.push(seg);
      byRootId.set(seg.rootThreadId, arr);
    }
    for (const arr of byRootId.values()) {
      if (shouldYield()) await yieldToIO();
      arr.sort(
        (a, b) =>
          a.mtimeMs - b.mtimeMs || a.segmentId.localeCompare(b.segmentId),
      );
    }

    return { bySegmentId, byRootId };
  }

  // 仅在跨根父段缺失时遍历文件名。复用并发请求，按需对命中段做 stat。
  private ensureFileMap() {
    if (this.fileMap) return this.fileMap;
    const root = this.rootDir;
    const files = new Map<string, SegmentFileInfo>();
    const scan = async () => {
      await this.walkRolloutDir(path.join(root, "sessions"), false, files, undefined, true);
      await this.walkRolloutDir(path.join(root, "archived_sessions"), true, files, undefined, true);
      return files;
    };
    const promise = scan().catch((err) => {
      if (this.fileMap === promise) this.fileMap = null;
      throw err;
    });
    this.fileMap = promise;
    return promise;
  }

  private async readHeader(seg: SegmentFileInfo) {
    const stamp = `${seg.mtimeMs}:${seg.sizeBytes}`;
    const cached = this.headerCache.get(seg.filePath);
    if (cached?.stamp === stamp) return cached.meta;
    const generation = this.index.generation;
    const meta = await readSegmentHeader(seg.filePath, seg.compressed);
    if (generation === this.index.generation) this.headerCache.set(seg.filePath, { stamp, meta });
    return meta;
  }

  private async readSessionIndex(onlyId?: string) {
    const result = new Map<string, { name: string; updatedAt?: string }>();
    const indexPath = path.join(this.rootDir, "session_index.jsonl");
    if (!fs.existsSync(indexPath)) return result;
    const shouldYield = timeSlice();
    const stream = fs.createReadStream(indexPath, { encoding: "utf8" });
    try {
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        if (shouldYield()) await yieldToIO();
        if (onlyId && !line.toLowerCase().includes(onlyId)) continue;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          const id = typeof obj.id === "string" ? obj.id.trim().toLowerCase() : "";
          const name = typeof obj.thread_name === "string" ? obj.thread_name.trim() : "";
          const updatedAt = typeof obj.updated_at === "string" ? obj.updated_at : undefined;
          if (id && name && (!onlyId || id === onlyId)) result.set(id, { name, updatedAt });
        } catch {
          // 写入中的尾行不影响之前的有效标题。
        }
      }
    } catch {
      // session_index 是可选的标题来源。
    } finally {
      stream.destroy();
    }
    return result;
  }

  private async sessionTitle(id: string) {
    const generation = this.index.generation;
    const stamp = fileStamp(path.join(this.rootDir, "session_index.jsonl"));
    const snapshot = this.index.snapshot;
    if (snapshot?.timestamps.sessionIndex === stamp) return snapshot.sessionIndex.get(id);
    const cached = this.titleCache.get(id);
    if (cached?.stamp === stamp) return cached.row;
    const row = (await this.readSessionIndex(id)).get(id);
    if (generation === this.index.generation) this.titleCache.set(id, { stamp, row });
    return row;
  }

  private async readSegmentBytes(
    seg: SegmentFileInfo,
  ): Promise<{ rawBytes: Buffer; freshMtimeMs: number; freshSizeBytes: number }> {
    const generation = this.index.generation;
    let freshMtimeMs = seg.mtimeMs;
    let freshSizeBytes = seg.sizeBytes;
    try {
      const stat = await fs.promises.stat(seg.filePath);
      freshMtimeMs = stat.mtimeMs;
      freshSizeBytes = stat.size;
    } catch {
      // use indexed stat if stat fails transiently
    }

    const cached = this.segmentBytesCache.get(seg.filePath);
    if (
      cached &&
      cached.mtimeMs === freshMtimeMs &&
      cached.sizeBytes === freshSizeBytes
    ) {
      return {
        rawBytes: cached.rawBytes,
        freshMtimeMs,
        freshSizeBytes,
      };
    }

    const buf = await fs.promises.readFile(seg.filePath);
    const rawBytes = seg.compressed
      ? Buffer.from(decompress(new Uint8Array(buf)))
      : buf;

    if (generation === this.index.generation) {
      this.segmentBytesCache.set(seg.filePath,
        { mtimeMs: freshMtimeMs, sizeBytes: freshSizeBytes, rawBytes },
        Math.max(1024, rawBytes.length),
      );
    }
    return { rawBytes, freshMtimeMs, freshSizeBytes };
  }

  private async readSegmentLines(
    seg: SegmentFileInfo,
    endByteOffset?: number,
  ): Promise<string[]> {
    const { rawBytes } = await this.readSegmentBytes(seg);
    const sliced =
      typeof endByteOffset === "number" &&
      endByteOffset > 0 &&
      endByteOffset < rawBytes.length
        ? rawBytes.subarray(0, endByteOffset)
        : rawBytes;
    return sliced
      .toString("utf-8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
  }

  private async buildBaseSummaryItem(
    rootThreadId: string,
    segs: SegmentFileInfo[],
    stateRow: StateDbRow | undefined,
    indexRow: { name: string; updatedAt?: string } | undefined,
    agg: ThreadAggregateCounts | undefined,
  ): Promise<Omit<ConversationSummary, "meta">> {
    const totalSize = segs.reduce((acc, s) => acc + s.sizeBytes, 0);
    const latestSeg = segs[segs.length - 1];
    const archived =
      Boolean(stateRow?.archived) || segs.every((s) => s.archived);

    let cwd = stateRow?.cwd ? stripVerbatimPrefix(stateRow.cwd) : "";
    let gitBranch = stateRow?.git_branch?.trim() || undefined;
    let sourceObj: unknown = stateRow?.source;
    let threadSource = stateRow?.thread_source ?? undefined;
    let startedAt = normalizeEpochIso(stateRow?.created_at);
    const updatedAt =
      normalizeEpochIso(stateRow?.updated_at) ||
      indexRow?.updatedAt ||
      (latestSeg
        ? new Date(latestSeg.mtimeMs).toISOString()
        : new Date().toISOString());

    if (!stateRow && segs.length > 0) {
      try {
        const meta = await this.readHeader(segs[0]);
        if (meta?.cwd) cwd = meta.cwd;
        if (meta?.gitBranch) gitBranch = meta.gitBranch;
        if (meta?.source !== undefined) sourceObj = meta.source;
        if (meta?.threadSource) threadSource = meta.threadSource;
        if (meta?.timestamp && !startedAt) startedAt = meta.timestamp;
      } catch {
        // ignore
      }
    }

    const { kind, parentThreadId } = classifyCodexThreadKind(
      sourceObj,
      threadSource,
    );

    const title =
      indexRow?.name?.trim() ||
      stateRow?.name?.trim() ||
      extractFirstLineTitle(stateRow?.title) ||
      extractFirstLineTitle(stateRow?.first_user_message) ||
      `Codex ${rootThreadId.slice(0, 8)}`;

    const previewRaw = (cleanCodexSummary(stateRow?.preview ?? "") ||
      cleanCodexSummary(stateRow?.first_user_message ?? "") ||
      cleanCodexSummary(stateRow?.title ?? ""))
      .replace(/\s+/g, " ")
      .trim();
    const preview =
      previewRaw.length <= 150 ? previewRaw : `${previewRaw.slice(0, 148)}…`;

    const model = stateRow?.model?.trim() || "gpt-6-sol";
    const reasoningEffort = stateRow?.reasoning_effort?.trim() || undefined;
    const modelLabel = formatCodexModelLabel(model, reasoningEffort);

    const tokensUsed =
      typeof stateRow?.tokens_used === "number" &&
      Number.isFinite(stateRow.tokens_used)
        ? stateRow.tokens_used
        : 0;

    const stats: ConversationStats = {
      turnCount: agg?.turnCount ?? (segs.length > 0 ? 1 : 0),
      userMessageCount: agg?.userMessageCount ?? 0,
      modelMessageCount: agg?.modelMessageCount ?? 0,
      thoughtCount: agg?.thoughtCount ?? 0,
      groundingCount: 0,
      attachmentCount: 0,
      toolCallCount: agg?.toolCallCount ?? 0,
      userTokens: 0,
      modelTokens: tokensUsed,
      thoughtTokens: 0,
      totalTokens: tokensUsed,
      tokenBreakdownAvailable: false,
      charCount: previewRaw.length,
    };

    return {
      id: rootThreadId,
      source: "codex",
      filename: `${rootThreadId}.jsonl`,
      title,
      model,
      modelLabel,
      sizeBytes: totalSize,
      updatedAt,
      startedAt,
      endedAt: updatedAt,
      preview,
      hasSystemInstruction: false,
      searchEnabled: false,
      sourceUri: `codex://threads/${rootThreadId}`,
      cwd: cwd || undefined,
      gitBranch,
      archived,
      threadKind: kind,
      threadKindLabel: threadKindLabelFor(kind),
      parentThreadId,
      segmentCount: segs.length,
      stats,
    };
  }

  private async buildIndexSnapshot(): Promise<CodexIndexSnapshot> {
    const generation = this.index.generation;
    const root = this.rootDir;
    const timestamps = this.probeTimestamps();
    const snapshot: CodexIndexSnapshot = {
      builtAt: Date.now(), dirExists: fs.existsSync(root), timestamps,
      bySegmentId: new Map(), byRootId: new Map(), sessionIndex: new Map(),
      stateRows: new Map(), aggMap: new Map(), baseSummaries: new Map(),
    };
    if (!snapshot.dirExists) return snapshot;
    const observers: ReturnType<typeof observeDataVersion>[] = [];
    try {
      for (const prefix of ["state", "thread_history"]) {
        observers.push(observeDataVersion(findHighestSqliteFile(root, prefix)));
      }
      const [files, sessionIndex] = await Promise.all([this.scanRolloutFiles(), this.readSessionIndex()]);
      if (generation !== this.index.generation) return snapshot;
      snapshot.byRootId = files.byRootId;
      snapshot.bySegmentId = files.bySegmentId;
      snapshot.sessionIndex = sessionIndex;
      snapshot.stateRows = readStateDbThreads(root);
      await yieldToIO();
      if (generation !== this.index.generation) return snapshot;
      snapshot.aggMap = await readThreadHistoryAggregates(root,
        (id) => files.bySegmentId.get(id)?.rootThreadId || id);
      const shouldYield = timeSlice();
      for (const [id, segs] of files.byRootId) {
        if (shouldYield()) await yieldToIO();
        if (generation !== this.index.generation) return snapshot;
        const base = await this.buildBaseSummaryItem(
          id, segs, snapshot.stateRows.get(id), sessionIndex.get(id), snapshot.aggMap.get(id),
        );
        snapshot.baseSummaries.set(id, base);
      }
      // 构建途中有其他连接提交时，下一次读取重新校准，不能覆盖本轮开头的时间戳。
      snapshot.builtAt = observers.some((watch) => watch?.changed()) ? 0 : Date.now();
      return snapshot;
    } finally {
      for (const observer of observers) {
        try { observer?.close(); } catch { /* 另一个观察连接仍需释放 */ }
      }
    }
  }

  private async ensureIndex(force = false): Promise<CodexIndexSnapshot> {
    const previous = this.index.snapshot;
    if (!force && previous) {
      const age = Date.now() - previous.builtAt;
      // 顶层目录时间不反映深层追加，保留低频校准，不能无限期信任主库或 WAL 时间戳。
      if (age < INDEX_HARD_TTL_MS || (previous.dirExists && age < INDEX_RECONCILE_MS &&
          timestampsEqual(this.probeTimestamps(), previous.timestamps))) return previous;
    }
    return this.index.load(force, () => this.buildIndexSnapshot());
  }

  async listConversations(
    options: { refresh?: boolean; live?: boolean } = {},
  ): Promise<ArchiveListResponse> {
    const emptyLive = options.live && this.index.snapshot?.byRootId.size === 0;
    const [snapshot, allMeta] = await Promise.all([
      this.ensureIndex(Boolean(options.refresh || emptyLive)),
      this.metaStore.getAll(),
    ]);

    if (!snapshot.dirExists) {
      return {
        archiveDir: this.rootDir,
        source: "codex",
        dirExists: false,
        counts: { active: 0, archived: 0, internal: 0 },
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
    for (const [rootId, base] of snapshot.baseSummaries.entries()) {
      if (shouldYield()) await yieldToIO();
      items.push({
        ...base,
        meta: normalizeMeta(allMeta[metaKey(rootId)]),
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
    let archived = 0;
    let internal = 0;
    let turns = 0;
    let tokens = 0;
    let thoughtTokens = 0;

    for (const item of items) {
      if (shouldYield()) await yieldToIO();
      const kind: ThreadKind = item.threadKind || "user";
      if (kind !== "user") {
        internal += 1;
      } else if (item.archived) {
        archived += 1;
      } else {
        active += 1;
        turns += item.stats.turnCount;
        tokens += item.stats.totalTokens;
        thoughtTokens += item.stats.thoughtTokens;
      }
    }

    return {
      archiveDir: this.rootDir,
      source: "codex",
      dirExists: true,
      counts: { active, archived, internal },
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

  private async selectHeadSegment(
    segs: SegmentFileInfo[],
    stateRow: StateDbRow | undefined,
    bySegmentId: Map<string, SegmentFileInfo>,
  ): Promise<SegmentFileInfo> {
    let preferred: SegmentFileInfo | undefined;
    if (stateRow?.rollout_path) {
      const normPath = path.basename(
        stripVerbatimPrefix(stateRow.rollout_path),
      );
      const match = normPath.match(ROLLOUT_FILE_RE);
      if (match) {
        const targetSegId = (match[2] || match[1]).toLowerCase();
        const found = bySegmentId.get(targetSegId);
        if (found) preferred = found;
      }
    }

    if (segs.length === 1) {
      return segs[0];
    }

    const parentIds = new Set<string>();
    const timestampBySeg = new Map<string, string>();

    for (const seg of segs) {
      try {
        const meta = await this.readHeader(seg);
        if (meta?.historyBase?.threadId) {
          parentIds.add(meta.historyBase.threadId.toLowerCase());
        }
        if (meta?.timestamp) {
          timestampBySeg.set(seg.segmentId, meta.timestamp);
        }
      } catch {
        // ignore unreadable segment
      }
    }

    const leaves = segs.filter((s) => !parentIds.has(s.segmentId));
    // 状态库可能略晚于新分段落盘，不能将已有子分段的父节点继续当作最新一段。
    if (preferred && leaves.some((s) => s.segmentId === preferred?.segmentId)) return preferred;
    const candidates = leaves.length > 0 ? leaves : segs;
    const sorted = [...candidates].sort((a, b) => {
      const tsA = timestampBySeg.get(a.segmentId) || "";
      const tsB = timestampBySeg.get(b.segmentId) || "";
      if (tsA !== tsB) return tsA.localeCompare(tsB);
      if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs;
      return a.segmentId.localeCompare(b.segmentId);
    });
    return sorted[sorted.length - 1];
  }

  private async freshSegment(seg: SegmentFileInfo) {
    const stat = await fs.promises.stat(seg.filePath).catch(() => null);
    return stat?.isFile() ? { ...seg, mtimeMs: stat.mtimeMs, sizeBytes: stat.size } : undefined;
  }

  async probeActivity(item: ConversationSummary) {
    const snapshot = this.index.snapshot;
    const segs = snapshot?.byRootId.get(item.id);
    if (!snapshot || !segs?.length) return this.getConversation(item.id);
    const head = await this.selectHeadSegment(segs, snapshot.stateRows.get(item.id), snapshot.bySegmentId);
    const lock = statMtimeMs(path.join(this.rootDir, "thread-writer-locks", `${item.id}.lock`));
    return logActivity(item, head.filePath, () => this.getConversation(item.id), lock);
  }

  async getConversation(idOrUri: string, options: { live?: boolean } = {}): Promise<ConversationDetail | null> {
    const threadId = this.resolveThreadId(idOrUri);
    if (!threadId) return null;
    const generation = this.index.generation;
    const snapshot = this.index.snapshot;
    const known = snapshot?.byRootId.get(threadId);
    const [allMeta, indexRow] = await Promise.all([this.metaStore.getAll(), this.sessionTitle(threadId)]);
    if (generation !== this.index.generation) return null;
    const stateRow = readStateDbThreads(this.rootDir, threadId).get(threadId);
    // 详情只依赖目标文件。实时读取仍需发现目录中新产生的分段。
    let freshSegStats: SegmentFileInfo[] = [];
    const hinted = stateRow?.rollout_path?.match(ROLLOUT_FILE_RE);
    const hintedId = (hinted?.[2] || hinted?.[1])?.toLowerCase();
    if (known && !options.live && (!hintedId || known.some((seg) => seg.segmentId === hintedId))) {
      const fresh = await Promise.all(known.map((seg) => this.freshSegment(seg)));
      if (fresh.every((seg) => !!seg)) freshSegStats = fresh;
    }
    if (!freshSegStats.length) {
      const files = await this.scanRolloutFiles(threadId);
      freshSegStats = files.byRootId.get(threadId) ?? [];
    }
    if (!freshSegStats.length || generation !== this.index.generation) return null;
    const userMeta = normalizeMeta(allMeta[metaKey(threadId)]);
    const lockMtime = statMtimeMs(path.join(this.rootDir, "thread-writer-locks", `${threadId}.lock`));
    const segments = new Map(freshSegStats.map((seg) => [seg.segmentId, seg]));
    const headSegment = await this.selectHeadSegment(freshSegStats, stateRow, segments);
    const chain: { seg: SegmentFileInfo; endOrdinalExclusive?: number; endByteOffset?: number }[] = [];
    const visited = new Set<string>();
    let complete = true;
    let seg: SegmentFileInfo | undefined = headSegment;
    let endOrdinalExclusive: number | undefined;
    let endByteOffset: number | undefined;
    while (seg && !visited.has(seg.segmentId)) {
      if (generation !== this.index.generation) return null;
      visited.add(seg.segmentId);
      chain.push({ seg, endOrdinalExclusive, endByteOffset });
      let history;
      try {
        history = (await this.readHeader(seg))?.historyBase;
      } catch (err) {
        // 选头与摘要严格限量。仅用户实际打开的分段允许从本就要读取的正文恢复超长元数据。
        if (!(err instanceof HeaderLimitError)) throw err;
        const lines = await this.readSegmentLines(seg, endByteOffset);
        history = parseRolloutMetaLine(lines[0] ?? "")?.historyBase;
      }
      if (!history) break;
      const parentId = history.threadId.toLowerCase();
      endOrdinalExclusive = history.endOrdinalExclusive;
      endByteOffset = history.endByteOffset;
      seg = segments.get(parentId);
      if (!seg) {
        const parent = snapshot?.bySegmentId.get(parentId);
        if (parent) seg = await this.freshSegment(parent);
        // 父段可能刚写入或归档。只失效自己观察到的映射，不清空并发重建的新映射。
        for (let attempt = 0; !seg && attempt < 2; attempt++) {
          if (generation !== this.index.generation) return null;
          const pendingMap = this.ensureFileMap();
          const found = (await pendingMap).get(parentId);
          if (found) seg = await this.freshSegment(found);
          if (!seg && this.fileMap === pendingMap) this.fileMap = null;
        }
        if (!seg) complete = false;
      }
    }
    if (generation !== this.index.generation) return null;
    const fingerprint = JSON.stringify([stateRow, indexRow, freshSegStats, chain]);
    const cached = complete ? this.detailCache.get(threadId) : undefined;
    if (cached?.fingerprint === fingerprint) {
      return { ...withActivity(cached.detail, lockMtime), meta: userMeta };
    }
    const chronologicalSegments: CodexSegmentInput[] = [];
    for (const { seg, endOrdinalExclusive, endByteOffset } of chain.reverse()) {
      if (generation !== this.index.generation) return null;
      chronologicalSegments.push({
        segmentId: seg.segmentId, lines: await this.readSegmentLines(seg, endByteOffset),
        endOrdinalExclusive, endByteOffset, sizeBytes: seg.sizeBytes,
      });
    }
    if (generation !== this.index.generation) return null;
    const archived =
      Boolean(stateRow?.archived) || freshSegStats.every((s) => s.archived);

    const seed: CodexThreadSummarySeed = {
      id: threadId,
      title:
        indexRow?.name?.trim() ||
        stateRow?.name?.trim() ||
        extractFirstLineTitle(stateRow?.title),
      updatedAt:
        normalizeEpochIso(stateRow?.updated_at) ||
        indexRow?.updatedAt ||
        new Date(headSegment.mtimeMs).toISOString(),
      startedAt: normalizeEpochIso(stateRow?.created_at),
      cwd: stateRow?.cwd ? stripVerbatimPrefix(stateRow.cwd) : undefined,
      gitBranch: stateRow?.git_branch?.trim() || undefined,
      archived,
      source: stateRow?.source,
      threadSource: stateRow?.thread_source,
      tokensUsed: stateRow?.tokens_used,
      model: stateRow?.model ?? undefined,
      reasoningEffort: stateRow?.reasoning_effort ?? undefined,
      preview: cleanCodexSummary(stateRow?.preview ?? "") || cleanCodexSummary(stateRow?.first_user_message ?? ""),
      segmentCount: chronologicalSegments.length,
      sizeBytes: freshSegStats.reduce((acc, s) => acc + s.sizeBytes, 0),
    };

    const detail = parseCodexRolloutEvents(
      chronologicalSegments,
      seed,
      userMeta,
    );

    rememberTail(detail, chronologicalSegments.at(-1)?.lines ?? [], headSegment.mtimeMs);
    if (complete) this.detailCache.set(threadId, { fingerprint, detail }, estimateDetailWeight(detail));
    return withActivity(detail, lockMtime);
  }

  async updateConversationMeta(
    idOrUri: string,
    patch: Partial<ConversationMeta>,
  ): Promise<ConversationMeta | null> {
    const threadId = this.resolveThreadId(idOrUri);
    if (!threadId) return null;
    let snapshot = await this.ensureIndex(false);
    if (!snapshot.byRootId.has(threadId)) {
      snapshot = await this.ensureIndex(true);
    }
    if (!snapshot.byRootId.has(threadId)) return null;
    return this.metaStore.update(metaKey(threadId), patch);
  }

  async resolveDeepLink(rawInput: string): Promise<DeepLinkResolution> {
    const threadId = this.resolveThreadId(rawInput);
    if (!threadId) return { id: null, exists: false };

    let snapshot = await this.ensureIndex(false);
    let base = snapshot.baseSummaries.get(threadId);
    if (!base) {
      snapshot = await this.ensureIndex(true);
      base = snapshot.baseSummaries.get(threadId);
    }
    if (!base) {
      return { id: threadId, exists: false };
    }
    return {
      id: threadId,
      exists: true,
      archived: base.archived,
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

    const {
      includeThoughts = false,
      includeArchived = true,
      includeInternal = false,
    } = options;

    const [snapshot, allMeta] = await Promise.all([
      this.ensureIndex(false),
      this.metaStore.getAll(),
    ]);
    if (!snapshot.dirExists) return [];

    const shouldYield = timeSlice();
    const summaryMap = new Map<string, ConversationSummary>();
    for (const [rootId, base] of snapshot.baseSummaries.entries()) {
      if (shouldYield()) await yieldToIO();
      summaryMap.set(rootId, {
        ...base,
        meta: normalizeMeta(allMeta[metaKey(rootId)]),
      });
    }

    const allowedItem = (item: ConversationSummary): boolean => {
      if (!includeArchived && item.archived) return false;
      if (!includeInternal && item.threadKind && item.threadKind !== "user") {
        return false;
      }
      return true;
    };

    const directId = parseCodexThreadLink(trimmed);
    if (directId && summaryMap.has(directId)) {
      const s = summaryMap.get(directId)!;
      if (!allowedItem(s)) return [];
      return [
        {
          conversationId: s.id,
          source: "codex",
          title: s.title,
          modelLabel: s.modelLabel,
          updatedAt: s.updatedAt,
          archived: s.archived,
          cwd: s.cwd,
          threadKind: s.threadKind,
          totalMatches: 1,
          matches: [
            {
              messageId: "msg-1",
              turnNumber: 1,
              role: "user",
              inThought: false,
              snippet: `精确匹配 Codex 线程 (${s.sourceUri})`,
            },
          ],
        },
      ];
    }

    const queryLower = trimmed.toLowerCase();
    const hitsByThread = new Map<string, SearchHit>();

    const appendHitMatch = (
      summary: ConversationSummary,
      match: SearchMatch,
    ) => {
      let hit = hitsByThread.get(summary.id);
      if (!hit) {
        hit = {
          conversationId: summary.id,
          source: "codex",
          title: summary.title,
          modelLabel: summary.modelLabel,
          updatedAt: summary.updatedAt,
          archived: summary.archived,
          cwd: summary.cwd,
          threadKind: summary.threadKind,
          totalMatches: 0,
          matches: [],
        };
        hitsByThread.set(summary.id, hit);
      }
      hit.totalMatches += 1;
      if (hit.matches.length < 5) {
        hit.matches.push(match);
      }
    };

    const matchDetailMessages = async (
      summary: ConversationSummary,
      detail: ConversationDetail,
    ) => {
      for (const msg of detail.messages) {
        if (shouldYield()) await yieldToIO();
        const body = messageBodyText(msg);
        if (body.toLowerCase().includes(queryLower)) {
          appendHitMatch(summary, {
            messageId: msg.id,
            turnNumber: msg.turnNumber,
            role: msg.role,
            inThought: false,
            snippet: buildSnippet(body, queryLower),
          });
        }
        if (
          includeThoughts &&
          msg.thought?.text &&
          msg.thought.text.toLowerCase().includes(queryLower)
        ) {
          appendHitMatch(summary, {
            messageId: msg.id,
            turnNumber: msg.turnNumber,
            role: "model",
            inThought: true,
            snippet: buildSnippet(msg.thought.text, queryLower),
          });
        }
      }
    };

    for (const item of summaryMap.values()) {
      if (shouldYield()) await yieldToIO();
      if (!allowedItem(item)) continue;
      const metaHaystack =
        `${item.title} ${item.cwd || ""} ${item.gitBranch || ""} ${item.meta.tags.join(" ")}`.toLowerCase();
      if (metaHaystack.includes(queryLower)) {
        appendHitMatch(item, {
          messageId: "msg-1",
          turnNumber: 1,
          role: "user",
          inThought: false,
          snippet: item.title + (item.cwd ? ` ${item.cwd}` : ""),
        });
      }
    }

    const sqliteRows = await searchThreadHistorySqlite(
      this.rootDir,
      trimmed,
      includeThoughts,
    );

    if (sqliteRows !== null) {
      const candidateCounts = new Map<string, number>();
      for (const row of sqliteRows) {
        if (shouldYield()) await yieldToIO();
        const rootId =
          snapshot.bySegmentId.get(row.segId)?.rootThreadId || row.segId;
        const summary = summaryMap.get(rootId);
        if (!summary || !allowedItem(summary)) continue;
        if (!row.text.toLowerCase().includes(queryLower)) continue;
        candidateCounts.set(rootId, (candidateCounts.get(rootId) ?? 0) + 1);
      }

      const rankedRootIds = Array.from(candidateCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 30)
        .map(([rootId]) => rootId);

      for (const rootId of rankedRootIds) {
        if (shouldYield()) await yieldToIO();
        const summary = summaryMap.get(rootId);
        if (!summary) continue;
        const detail = await this.getConversation(rootId);
        if (detail) {
          await matchDetailMessages(summary, detail);
        }
      }
    } else {
      const candidates = Array.from(summaryMap.values())
        .filter(allowedItem)
        .sort((a, b) =>
          (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt),
        )
        .slice(0, 100);
      for (const item of candidates) {
        if (shouldYield()) await yieldToIO();
        const detail = await this.getConversation(item.id);
        if (!detail) continue;
        await matchDetailMessages(item, detail);
      }
    }

    return Array.from(hitsByThread.values()).sort(
      (a, b) => b.totalMatches - a.totalMatches,
    );
  }

  resolveAttachmentPath(rawPath: string): string | null {
    const clean = stripVerbatimPrefix(rawPath);
    if (!clean) return null;
    const resolved = path.resolve(clean);
    const ext = path.extname(resolved).toLowerCase();
    if (!SAFE_IMAGE_EXTS.has(ext)) return null;

    const allowedRoots = [
      path.resolve(this.rootDir, "attachments"),
      path.resolve(this.rootDir, "visualizations"),
    ];
    const resolvedLower = resolved.toLowerCase();
    const inAllowedRoot = allowedRoots.some((root) => {
      const rootPrefix = root.toLowerCase() + path.sep;
      return resolvedLower.startsWith(rootPrefix);
    });
    const tempRoot = path.resolve(os.tmpdir());
    const isTempClipboardImage =
      path.dirname(resolved).toLowerCase() === tempRoot.toLowerCase() &&
      /^codex-clipboard-[0-9a-f-]{8,64}\.(png|jpe?g|webp|gif)$/i.test(
        path.basename(resolved),
      );
    if (!inAllowedRoot && !isTempClipboardImage) return null;

    try {
      const lstat = fs.lstatSync(resolved);
      if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > 20 * 1024 * 1024) {
        return null;
      }
      return resolved;
    } catch {
      return null;
    }
  }
}

export const CodexSourcePlugin: ArchiveSourcePlugin = {
  id: "codex",
  name: "Codex",
  title: "Codex",
  description: "本地 Codex 会话记录与工具调用回溯。",
  icon: "codex",
  defaultEnabled: true,
  defaultDirHint: "~/.codex",
  capabilities: {
    supportsDeepLink: true,
    deepLinkPlaceholder:
      "例如：codex://threads/01a1912a-8cfa-7640-b8bd-93eca615f782",
    deepLinkPrefixes: ["codex://threads/", "codex://thread/"],
    acceptsUuidDeepLink: true,
    externalOpenLabel: "在 Codex 中打开",
    supportsArchivedScope: true,
    supportsInternalScope: true,
    supportsWorkspaceCwd: true,
    supportsToolCalls: true,
  },
  resolveDefaultDir(env) {
    const configured = env.CODEX_HOME?.trim();
    return configured
      ? path.resolve(configured)
      : path.join(os.homedir(), ".codex");
  },
  createInstance({ rootDir, metaStore }) {
    return new CodexArchiveInstance(rootDir, metaStore);
  },
};
