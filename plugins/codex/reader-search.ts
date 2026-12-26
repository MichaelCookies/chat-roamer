import { timeSlice, yieldToIO } from "../lib/index-refresh";
import { cleanCodexPreviewText } from "../lib/message-cleaner";
import { type ReaderIO, type SourceSearchOptions } from "../lib/reader";
import { normalizeMeta } from "../../shared/markdown-export";
import { messageBodyText } from "../../shared/text-utils";
import type {
  ConversationDetail,
  ConversationSummary,
  SearchHit,
  SearchMatch,
  ThreadKind,
} from "../../shared/types";
import { parseCodexThreadLink } from "./parser";
import {
  searchThreadHistorySqlite,
  type CodexGlobalStateInfo,
  type StateDbRow,
  type ThreadAggregateCounts,
} from "./sqlite-reader";

export const ROLLOUT_FILE_RE =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\.(jsonl(?:\.zst)?)$/i;

export const MAX_SEGMENT_CACHE_ENTRIES = 64;
export const INDEX_HARD_TTL_MS = 2_000;
export const INDEX_RECONCILE_MS = 60_000;

export interface SegmentFileInfo {
  filePath: string;
  rootThreadId: string;
  segmentId: string;
  compressed: boolean;
  archived: boolean;
  sizeBytes: number;
  mtimeMs: number;
}

export interface CachedBytesEntry {
  mtimeMs: number;
  sizeBytes: number;
  rawBytes: Uint8Array;
}

export interface CachedDetailEntry {
  fingerprint: string;
  detail: ConversationDetail;
}

export interface IndexTimestamps {
  stateDb: string;
  historyDb: string;
  sessionIndex: string;
  globalState: string;
  sessionsDirMtimeMs: number;
  archivedDirMtimeMs: number;
}

export interface CodexIndexSnapshot {
  builtAt: number;
  dirExists: boolean;
  timestamps: IndexTimestamps;
  bySegmentId: Map<string, SegmentFileInfo>;
  byRootId: Map<string, SegmentFileInfo[]>;
  sessionIndex: Map<string, { name: string; updatedAt?: string }>;
  globalState: CodexGlobalStateInfo;
  stateRows: Map<string, StateDbRow>;
  aggMap: Map<string, ThreadAggregateCounts>;
  baseSummaries: Map<string, Omit<ConversationSummary, "meta">>;
}

export function normalizeEpochIso(raw: unknown): string | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return undefined;
  }
  const ms = raw > 1e12 ? raw : raw * 1000;
  return new Date(ms).toISOString();
}

export function buildSnippet(text: string, queryLower: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const idx = flat.toLowerCase().indexOf(queryLower);
  if (idx < 0) return flat.slice(0, 140);
  const start = Math.max(0, idx - 46);
  const end = Math.min(flat.length, idx + queryLower.length + 74);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/** SQLite 摘要可能在包装头中途截断。优先使用完整的首条消息，详情还可回退到日志正文。 */
export function cleanCodexSummary(raw: string): string {
  const cleaned = cleanCodexPreviewText(raw);
  return /^(?:# Response annotations:|<response-annotations>)/i.test(cleaned) ? "" : cleaned;
}

export function extractFirstLineTitle(raw?: string | null): string {
  if (!raw) return "";
  const first = cleanCodexSummary(raw)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!first) return "";
  return first.length <= 90 ? first : `${first.slice(0, 88)}…`;
}

export function resolveBestCodexTitle(params: {
  globalTitle?: string;
  indexRow?: { name: string; updatedAt?: string };
  stateRow?: StateDbRow;
}): string {
  const globalClean = extractFirstLineTitle(params.globalTitle);
  if (globalClean) return globalClean;
  const stateNameClean = extractFirstLineTitle(params.stateRow?.name);
  if (stateNameClean) return stateNameClean;
  const stateTitleClean = extractFirstLineTitle(params.stateRow?.title);
  const firstUserClean = extractFirstLineTitle(params.stateRow?.first_user_message);
  const indexClean = extractFirstLineTitle(params.indexRow?.name);
  if (stateTitleClean && indexClean) {
    if (firstUserClean && stateTitleClean !== firstUserClean && indexClean === firstUserClean) {
      return stateTitleClean;
    }
    const stateUpdatedIso = normalizeEpochIso(params.stateRow?.updated_at);
    if (stateUpdatedIso && params.indexRow?.updatedAt && stateUpdatedIso > params.indexRow.updatedAt) {
      return stateTitleClean;
    }
    return indexClean;
  }
  return indexClean || stateTitleClean || firstUserClean || "";
}

export function timestampsEqual(a: IndexTimestamps, b: IndexTimestamps): boolean {
  return (
    a.stateDb === b.stateDb &&
    a.historyDb === b.historyDb &&
    a.sessionIndex === b.sessionIndex &&
    a.globalState === b.globalState &&
    a.sessionsDirMtimeMs === b.sessionsDirMtimeMs &&
    a.archivedDirMtimeMs === b.archivedDirMtimeMs
  );
}

export function threadKindLabelFor(kind: ThreadKind): string | undefined {
  if (kind === "guardian") return "Guardian 审查";
  if (kind === "subagent") return "子代理";
  return undefined;
}

export async function executeCodexConversationSearch(params: {
  io: ReaderIO;
  rootDir: string;
  snapshot: CodexIndexSnapshot;
  getConversation: (id: string) => Promise<ConversationDetail | null>;
  query: string;
  options?: SourceSearchOptions;
}): Promise<SearchHit[]> {
  const { io, rootDir, snapshot, getConversation, query, options = {} } = params;
  const trimmed = query.trim();
  if (!trimmed || !snapshot.dirExists) return [];

  const {
    includeThoughts = false,
    includeArchived = true,
    includeInternal = false,
  } = options;

  const shouldYield = timeSlice();
  const summaryMap = new Map<string, ConversationSummary>();
  for (const [rootId, base] of snapshot.baseSummaries.entries()) {
    if (shouldYield()) await yieldToIO();
    summaryMap.set(rootId, {
      ...base,
      meta: normalizeMeta(),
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

  const appendHitMatch = (summary: ConversationSummary, match: SearchMatch) => {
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

  const matchDetailMessages = async (summary: ConversationSummary, detail: ConversationDetail) => {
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

  const sqliteRows = await searchThreadHistorySqlite(io, rootDir, trimmed, includeThoughts);

  if (sqliteRows !== null) {
    const candidateCounts = new Map<string, number>();
    for (const row of sqliteRows) {
      if (shouldYield()) await yieldToIO();
      const rootId = snapshot.bySegmentId.get(row.segId)?.rootThreadId || row.segId;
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
      const detail = await getConversation(rootId);
      if (detail) {
        await matchDetailMessages(summary, detail);
      }
    }
  } else {
    const candidates = Array.from(summaryMap.values())
      .filter(allowedItem)
      .sort((a, b) => (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt))
      .slice(0, 100);
    for (const item of candidates) {
      if (shouldYield()) await yieldToIO();
      const detail = await getConversation(item.id);
      if (!detail) continue;
      await matchDetailMessages(item, detail);
    }
  }

  return Array.from(hitsByThread.values()).sort((a, b) => b.totalMatches - a.totalMatches);
}
