import { IndexRefresh, timeSlice, yieldToIO } from "../lib/index-refresh";
import {
  normalizeMeta,
  parseValidIso,
  toConversationSummary,
} from "../../shared/markdown-export";
import {
  parseAntigravityFtsFallback,
  parseAntigravityTranscript,
  type AntigravityFtsChunk,
  type AntigravityTranscriptSeed,
} from "../../shared/plugin-parsers";
import type {
  ArchiveListResponse,
  ConversationDetail,
  ConversationSummary,
  SearchHit,
  SearchMatch,
} from "../../shared/types";
import { estimateDetailWeight, LruCache } from "../../shared/lru-cache";
import { activity, ReaderIO, path, type SourceSearchOptions, type DeepLinkResolution } from "../lib/reader";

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

async function readDbSummaries(io: ReaderIO, dbPath: string, onlyId?: string) {
  const map = new Map<string, Record<string, unknown>>();
  try {
    const rows = await io.query(dbPath, "SELECT * FROM conversation_summaries" + (onlyId ? " WHERE conversation_id = ?" : ""), onlyId ? [onlyId] : []);
    for (const row of rows) {
      const id = readStringField(row, "conversation_id");
      if (id) map.set(id, row);
    }
  } catch { /* 无摘要库时仅使用日志 */ }
  return map;
}

async function readFtsChunks(io: ReaderIO, dbPath: string, id: string): Promise<AntigravityFtsChunk[]> {
  const rows = await io.query(dbPath, "SELECT user_body, agent_body FROM conversations_fts WHERE conversation_id = ?", [id]).catch(() => []);
  return rows.map(row => ({
    userBody: typeof row.user_body === "string" ? row.user_body : undefined,
    agentBody: typeof row.agent_body === "string" ? row.agent_body : undefined,
  }));
}

export const { rememberTail, withActivity, logActivity } = activity((event, detail) => {
  const type = event.type.toUpperCase();
  if (type === "ERROR_MESSAGE") return "idle";
  if (type === "PLANNER_RESPONSE") {
    if (event.tool_calls?.length) return "waiting_tool";
    if (event.content?.trim?.()) return "idle";
  }
  if (type === "GENERIC") {
    if (!detail) return "fallback";
    if (detail.messages.at(-1)?.toolCalls?.some(t => !t.status)) return "waiting_tool";
  }
  return "writing";
});

export class AntigravityArchiveInstance {
  readonly sourceId = "antigravity" as const;

  private rootDir: string;

  private readonly detailCache = new LruCache<string, CachedDetailEntry>({
    maxEntries: 200,
    maxWeightBytes: 64 * 1024 * 1024,
  });
  private readonly index = new IndexRefresh<AntigravityIndexSnapshot>();
  private readonly summaryCache = new Map<string, { fingerprint: string; fromFts: boolean; summary: ConversationSummary }>();

  constructor(public io: ReaderIO) {
    this.rootDir = io.root;
  }

  getRootDir(): string {
    return this.rootDir;
  }

  async switchRoot(io: ReaderIO): Promise<ArchiveListResponse> {
    this.rootDir = io.root;
    this.io = io;
    this.detailCache.clear();
    this.summaryCache.clear();
    this.index.reset();
    return this.listConversations({ refresh: true });
  }

  private async collectScannedRoots() {
    const roots: ScannedRootDir[] = [];
    const baseName = path.basename(this.rootDir).toLowerCase();
    const isCliRoot = baseName === "antigravity-cli";

    if (await this.io.exists(this.rootDir)) {
      roots.push({
        dir: this.rootDir,
        defaultChannel: isCliRoot ? "cli" : "desktop",
        labelPrefix: isCliRoot ? "antigravity-cli" : "antigravity",
      });
    }

    if (baseName === "antigravity") {
      const siblingCli = "antigravity-cli";
      if (await this.io.exists(siblingCli)) {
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
    const roots = await this.collectScannedRoots();
    if (roots.length === 0) {
      return { dirExists: false, recordsById: new Map() };
    }

    const recordsById = new Map<string, AntigravityRecord>();

    for (const root of roots) {
      const dbPath = path.join(root.dir, "conversation_summaries.db");
      const dbRows = await readDbSummaries(this.io, dbPath, onlyId);
      const dbExists = await this.io.exists(dbPath);
      const dbStamp = dbExists ? await this.io.sqliteStamp(dbPath) : undefined;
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

      if (await this.io.exists(brainDir)) {
        try {
          const ids = onlyId ? [onlyId] : (await this.io.entries(brainDir))
            .filter((entry) => entry.isDirectory).map((entry) => entry.name);
          for (const convId of ids) {
            if (shouldYield()) await yieldToIO();
            const logsDir = path.join(brainDir, convId, ".system_generated", "logs");
            const fullCandidate = path.join(logsDir, "transcript_full.jsonl");
            const compactCandidate = path.join(logsDir, "transcript.jsonl");
            let chosenPath: string | null = null;
            let isFull = false;

            if (await this.io.exists(fullCandidate)) {
              chosenPath = fullCandidate;
              isFull = true;
            } else if (await this.io.exists(compactCandidate)) {
              chosenPath = compactCandidate;
              isFull = false;
            }

            if (chosenPath) {
              try {
                const stat = await this.io.stat(chosenPath);
                if (stat.isFile && stat.size > 0 && stat.size <= 64 * 1024 * 1024) {
                  transcriptFiles.set(convId, {
                    transcriptPath: chosenPath,
                    relativeFilename: chosenPath,
                    sizeBytes: stat.size,
                    mtimeMs: stat.mtimeMs,
                    updatedAt: new Date(stat.mtimeMs).toISOString(),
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
  ): Promise<CachedDetailEntry | null> {
    const generation = this.index.generation;
    const meta = normalizeMeta();
    const cached = this.detailCache.get(record.id);
    if (cached && cached.fingerprint === recordStamp(record, cached.fromFts)) {
      return { ...cached, detail: { ...withActivity(cached.detail), meta } };
    }

    let parsed: ConversationDetail | null = null;
    if (record.transcriptPath) {
      try {
        const rawText = await this.io.text(record.transcriptPath);
        parsed = parseAntigravityTranscript(rawText, record, meta);
        if (parsed) rememberTail(parsed, rawText.trimEnd().split(/\r?\n/), record.mtimeMs);
      } catch {
        parsed = null;
      }
    }

    const fromFts = !parsed;
    if (!parsed) {
      for (const db of record.ftsSources) {
        const ftsChunks = await readFtsChunks(this.io, db.path, record.id);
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
        const entry = await this.loadRecordDetail(record);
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

    const shouldYield = timeSlice();
    const items: ConversationSummary[] = [];
    for (const item of snapshot.summaries) {
      if (shouldYield()) await yieldToIO();
      items.push({ ...item, meta: normalizeMeta() });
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
    return logActivity(this.io, record.transcriptPath, () => this.getConversation(item.id));
  }

  async getConversation(id: string, _options: { live?: boolean } = {}): Promise<ConversationDetail | null> {
    id = id.trim().match(UUID_LINK_RE)?.[1]?.toLowerCase() ?? id;
    if (!/^[a-z0-9_-][a-z0-9_.-]*$/i.test(id)) return null;
    const generation = this.index.generation;
    const { recordsById } = await this.scanRecords(id);
    if (generation !== this.index.generation) return null;
    const record = recordsById.get(id);
    if (record) return (await this.loadRecordDetail(record))?.detail ?? null;
    // 旧版本可能只保留 FTS 文本，既无日志也没有对应的摘要行。
    for (const root of await this.collectScannedRoots()) {
      const ftsChunks = await readFtsChunks(this.io, path.join(root.dir, "conversation_summaries.db"), id);
      if (!ftsChunks.length) continue;
      const detail = parseAntigravityFtsFallback({
        id, filename: `${root.labelPrefix}/conversation_summaries.db#${id}`,
        sizeBytes: 0, updatedAt: new Date(0).toISOString(), clientChannel: root.defaultChannel, ftsChunks,
      }, normalizeMeta());
      if (detail) return withActivity(detail);
    }
    return null;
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
        const detail = (await this.loadRecordDetail(record))?.detail;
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
