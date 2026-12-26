import { IndexRefresh, timeSlice, yieldToIO } from "../lib/index-refresh";
import { HeaderLimitError, readSegmentHeader } from "./segment-header";
import { decompress } from "fzstd";
import { normalizeMeta } from "../../shared/markdown-export";
import { isScratchWorkspacePath } from "../../shared/scratch-workspace";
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
} from "./parser";
import type {
  ArchiveListResponse,
  ConversationDetail,
  ConversationStats,
  ConversationSummary,
  SearchHit,
  ThreadKind,
} from "../../shared/types";
import { estimateDetailWeight, LruCache } from "../../shared/lru-cache";
import { activity, ReaderIO, path, type SourceSearchOptions, type DeepLinkResolution, type Entry, type FileStat } from "../lib/reader";
import {
  findHighestSqliteFile,
  readCodexGlobalState,
  readStateDbThreads,
  readThreadHistoryAggregates,
  type CodexGlobalStateInfo,
  type StateDbRow,
  type ThreadAggregateCounts,
} from "./sqlite-reader";
import {
  cleanCodexSummary,
  executeCodexConversationSearch,
  INDEX_HARD_TTL_MS,
  INDEX_RECONCILE_MS,
  MAX_SEGMENT_CACHE_ENTRIES,
  normalizeEpochIso,
  resolveBestCodexTitle,
  ROLLOUT_FILE_RE,
  threadKindLabelFor,
  timestampsEqual,
  type CachedBytesEntry,
  type CachedDetailEntry,
  type CodexIndexSnapshot,
  type IndexTimestamps,
  type SegmentFileInfo,
} from "./reader-search";

export const { rememberTail, withActivity, logActivity } = activity(event => {
  const type = event.payload?.type ?? event.type;
  if (["token_count", "thread_name_updated"].includes(type)) return;
  if (["task_complete", "turn_aborted", "turn_complete"].includes(type)) return "idle";
  if (["function_call", "custom_tool_call", "exec_command_begin", "mcp_tool_call_begin"].includes(type) ||
      (type === "item_started" && /Command|Tool|FileChange/i.test(event.payload?.item?.type ?? ""))) return "waiting_tool";
  return "writing";
});

export class CodexArchiveInstance {
  readonly sourceId = "codex";
  private rootDir: string;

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

  constructor(public io: ReaderIO) {
    this.rootDir = io.root;
  }

  getRootDir(): string {
    return this.rootDir;
  }

  async switchRoot(io: ReaderIO): Promise<ArchiveListResponse> {
    this.rootDir = io.root;
    this.io = io;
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

  private async probeTimestamps(): Promise<IndexTimestamps> {
    return {
      stateDb: await this.io.sqliteStamp(await findHighestSqliteFile(this.io, this.rootDir, "state")),
      historyDb: await this.io.sqliteStamp(await findHighestSqliteFile(this.io, this.rootDir, "thread_history")),
      sessionIndex: await this.io.stamp(path.join(this.rootDir, "session_index.jsonl")),
      globalState: await this.io.stamp(path.join(this.rootDir, ".codex-global-state.json")),
      sessionsDirMtimeMs: await this.io.mtime(path.join(this.rootDir, "sessions")),
      archivedDirMtimeMs: await this.io.mtime(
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
    if (!await this.io.exists(dirPath)) return;
    const stack: string[] = [dirPath];
    while (stack.length > 0) {
      const current = stack.pop()!;
      let entries: Entry[];
      try {
        entries = await this.io.entries(current);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (shouldYield()) await yieldToIO();
        const fullPath = path.join(current, entry.name);
        if (entry.isDirectory) {
          stack.push(fullPath);
          continue;
        }
        if (!entry.isFile) continue;
        const match = entry.name.match(ROLLOUT_FILE_RE);
        if (!match || (onlyThread && match[1].toLowerCase() !== onlyThread)) continue;
        let stat: FileStat | undefined;
        try {
          if (!namesOnly) stat = await this.io.stat(fullPath);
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
    const meta = await readSegmentHeader(this.io, seg.filePath, seg.compressed);
    if (generation === this.index.generation) this.headerCache.set(seg.filePath, { stamp, meta });
    return meta;
  }

  private async readSessionIndex(onlyId?: string) {
    const result = new Map<string, { name: string; updatedAt?: string }>();
    const indexPath = path.join(this.rootDir, "session_index.jsonl");
    if (!await this.io.exists(indexPath)) return result;
    const shouldYield = timeSlice();
    try {
      for (const line of (await this.io.text(indexPath)).split(/\r?\n/)) {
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

    }
    return result;
  }

  private async sessionTitle(id: string) {
    const generation = this.index.generation;
    const stamp = await this.io.stamp(path.join(this.rootDir, "session_index.jsonl"));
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
  ): Promise<{ rawBytes: Uint8Array; freshMtimeMs: number; freshSizeBytes: number }> {
    const generation = this.index.generation;
    let freshMtimeMs = seg.mtimeMs;
    let freshSizeBytes = seg.sizeBytes;
    try {
      const stat = await this.io.stat(seg.filePath);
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

    const buf = await this.io.bytes(seg.filePath, 0, freshSizeBytes);
    const rawBytes = seg.compressed
      ? decompress(buf)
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
    return new TextDecoder().decode(sliced)
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
  }

  private async buildBaseSummaryItem(
    rootThreadId: string,
    segs: SegmentFileInfo[],
    stateRow: StateDbRow | undefined,
    indexRow: { name: string; updatedAt?: string } | undefined,
    agg: ThreadAggregateCounts | undefined,
    globalState: CodexGlobalStateInfo,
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
      resolveBestCodexTitle({
        globalTitle: globalState.titles.get(rootThreadId),
        indexRow,
        stateRow,
      }) || `Codex ${rootThreadId.slice(0, 8)}`;

    const isScratch =
      globalState.projectlessIds.has(rootThreadId) || isScratchWorkspacePath(cwd);

    const previewRaw = (cleanCodexSummary(stateRow?.preview ?? "") ||
      cleanCodexSummary(stateRow?.first_user_message ?? "") ||
      cleanCodexSummary(stateRow?.title ?? ""))
      .replace(/\s+/g, " ")
      .trim();
    const preview =
      previewRaw.length <= 150 ? previewRaw : `${previewRaw.slice(0, 148)}…`;

    const model = stateRow?.model?.trim() || "";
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
      ...(isScratch ? { isScratchWorkspace: true } : {}),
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
    const timestamps = await this.probeTimestamps();
    const snapshot: CodexIndexSnapshot = {
      builtAt: Date.now(), dirExists: await this.io.exists(root), timestamps,
      bySegmentId: new Map(), byRootId: new Map(), sessionIndex: new Map(),
      globalState: { projectlessIds: new Set(), titles: new Map() },
      stateRows: new Map(), aggMap: new Map(), baseSummaries: new Map(),
    };
    if (!snapshot.dirExists) return snapshot;
    const observers: Array<() => Promise<boolean>> = [];
    try {
      for (const prefix of ["state", "thread_history"]) {
        const end = await this.io.watch(await findHighestSqliteFile(this.io, root, prefix));
        if (end) observers.push(end);
      }
      const [files, sessionIndex, globalState] = await Promise.all([
        this.scanRolloutFiles(),
        this.readSessionIndex(),
        readCodexGlobalState(this.io, root),
      ]);
      if (generation !== this.index.generation) return snapshot;
      snapshot.byRootId = files.byRootId;
      snapshot.bySegmentId = files.bySegmentId;
      snapshot.sessionIndex = sessionIndex;
      snapshot.globalState = globalState;
      snapshot.stateRows = await readStateDbThreads(this.io, root);
      await yieldToIO();
      if (generation !== this.index.generation) return snapshot;
      snapshot.aggMap = await readThreadHistoryAggregates(this.io, root,
        (id) => files.bySegmentId.get(id)?.rootThreadId || id);
      const shouldYield = timeSlice();
      for (const [id, segs] of files.byRootId) {
        if (shouldYield()) await yieldToIO();
        if (generation !== this.index.generation) return snapshot;
        const base = await this.buildBaseSummaryItem(
          id, segs, snapshot.stateRows.get(id), sessionIndex.get(id), snapshot.aggMap.get(id), globalState,
        );
        snapshot.baseSummaries.set(id, base);
      }
      // 构建途中有其他连接提交时，下一次读取重新校准，不能覆盖本轮开头的时间戳。
      snapshot.builtAt = Date.now();
      return snapshot;
    } finally {
      if ((await Promise.all(observers.map(end => end()))).some(Boolean)) snapshot.builtAt = 0;
    }
  }

  private async ensureIndex(force = false): Promise<CodexIndexSnapshot> {
    const previous = this.index.snapshot;
    if (!force && previous) {
      const age = Date.now() - previous.builtAt;
      // 顶层目录时间不反映深层追加，保留低频校准，不能无限期信任主库或 WAL 时间戳。
      if (age < INDEX_HARD_TTL_MS || (previous.dirExists && age < INDEX_RECONCILE_MS &&
          timestampsEqual(await this.probeTimestamps(), previous.timestamps))) return previous;
    }
    return this.index.load(force, () => this.buildIndexSnapshot());
  }

  async listConversations(
    options: { refresh?: boolean; live?: boolean } = {},
  ): Promise<ArchiveListResponse> {
    const emptyLive = options.live && this.index.snapshot?.byRootId.size === 0;
    const snapshot = await this.ensureIndex(Boolean(options.refresh || emptyLive));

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
    for (const base of snapshot.baseSummaries.values()) {
      if (shouldYield()) await yieldToIO();
      items.push({
        ...base,
        meta: normalizeMeta(),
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
    const stat = await this.io.stat(seg.filePath).catch(() => null);
    return stat?.isFile ? { ...seg, mtimeMs: stat.mtimeMs, sizeBytes: stat.size } : undefined;
  }

  async probeActivity(item: ConversationSummary) {
    const snapshot = this.index.snapshot;
    const segs = snapshot?.byRootId.get(item.id);
    if (!snapshot || !segs?.length) return this.getConversation(item.id);
    const head = await this.selectHeadSegment(segs, snapshot.stateRows.get(item.id), snapshot.bySegmentId);
    const lock = await this.io.mtime(path.join(this.rootDir, "thread-writer-locks", `${item.id}.lock`));
    return logActivity(this.io, head.filePath, () => this.getConversation(item.id), lock);
  }

  async getConversation(idOrUri: string, options: { live?: boolean } = {}): Promise<ConversationDetail | null> {
    const threadId = this.resolveThreadId(idOrUri);
    if (!threadId) return null;
    const generation = this.index.generation;
    const snapshot = this.index.snapshot;
    const known = snapshot?.byRootId.get(threadId);
    const indexRow = await this.sessionTitle(threadId);
    if (generation !== this.index.generation) return null;
    const [stateRowsMap, globalState] = await Promise.all([
      readStateDbThreads(this.io, this.rootDir, threadId),
      readCodexGlobalState(this.io, this.rootDir),
    ]);
    const stateRow = stateRowsMap.get(threadId);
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
    const userMeta = normalizeMeta();
    const lockMtime = await this.io.mtime(path.join(this.rootDir, "thread-writer-locks", `${threadId}.lock`));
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

    const resolvedCwd = stateRow?.cwd ? stripVerbatimPrefix(stateRow.cwd) : undefined;
    const isScratch =
      globalState.projectlessIds.has(threadId) || isScratchWorkspacePath(resolvedCwd);
    const latestSegIso = new Date(headSegment.mtimeMs).toISOString();
    const stateUpdatedIso = normalizeEpochIso(stateRow?.updated_at);
    const indexUpdatedIso = indexRow?.updatedAt;
    const latestUpdatedIso = [stateUpdatedIso, indexUpdatedIso, latestSegIso]
      .filter((v): v is string => Boolean(v))
      .sort()
      .at(-1) ?? latestSegIso;

    const seed: CodexThreadSummarySeed = {
      id: threadId,
      title:
        resolveBestCodexTitle({
          globalTitle: globalState.titles.get(threadId),
          indexRow,
          stateRow,
        }) || undefined,
      updatedAt: latestUpdatedIso,
      startedAt: normalizeEpochIso(stateRow?.created_at),
      cwd: resolvedCwd,
      isScratchWorkspace: isScratch || undefined,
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
    const snapshot = await this.ensureIndex(false);
    return executeCodexConversationSearch({
      io: this.io,
      rootDir: this.rootDir,
      snapshot,
      getConversation: (id) => this.getConversation(id),
      query: trimmed,
      options,
    });
  }
}
