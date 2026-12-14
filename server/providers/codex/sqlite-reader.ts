import { timeSlice, yieldToIO } from "../index-refresh";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

interface SqliteStatementLike {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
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

export interface StateDbRow {
  id: string;
  rollout_path?: string;
  created_at?: number;
  updated_at?: number;
  source?: string;
  cwd?: string;
  title?: string;
  name?: string | null;
  archived?: number;
  tokens_used?: number;
  first_user_message?: string;
  model?: string | null;
  reasoning_effort?: string | null;
  git_branch?: string | null;
  preview?: string;
  thread_source?: string | null;
}

export interface ThreadAggregateCounts {
  turnCount: number;
  userMessageCount: number;
  modelMessageCount: number;
  thoughtCount: number;
  toolCallCount: number;
}

export interface SqliteSearchItemRow {
  segId: string;
  itemType: string;
  text: string;
}

const require = createRequire(import.meta.url);

function loadSqliteModule(): SqliteModuleLike | null {
  try {
    return require("node:sqlite") as SqliteModuleLike;
  } catch {
    return null;
  }
}

export function findHighestSqliteFile(
  codexDir: string,
  prefix: string,
): string | null {
  try {
    const entries = fs.readdirSync(codexDir, { withFileTypes: true });
    const re = new RegExp(`^${prefix}_(\\d+)\\.sqlite$`, "i");
    let best: { ver: number; filePath: string } | null = null;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const m = entry.name.match(re);
      if (!m) continue;
      const ver = Number(m[1]);
      if (!best || ver > best.ver) {
        best = { ver, filePath: path.join(codexDir, entry.name) };
      }
    }
    return best?.filePath ?? null;
  } catch {
    return null;
  }
}

/** 仅在一次索引构建期间保留观察连接，前后两次读取必须使用同一连接。 */
export function observeDataVersion(file: string | null) {
  const sqlite = loadSqliteModule();
  if (!file || !sqlite) return undefined;
  let db: SqliteDbLike | undefined;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    const statement = db.prepare("PRAGMA data_version");
    const before = statement.get()?.data_version;
    const connection = db;
    return {
      changed() {
        try { return statement.get()?.data_version !== before; }
        catch { return true; }
      },
      close() { connection.close(); },
    };
  } catch {
    try { db?.close(); } catch { /* 观察器初始化失败时降级至文件指纹 */ }
    return undefined;
  }
}

/**
 * 以严格只读模式读取 `state_*.sqlite` 的 `threads` 元数据表。
 */
export function readStateDbThreads(codexDir: string, threadId?: string): Map<string, StateDbRow> {
  const map = new Map<string, StateDbRow>();
  const sqliteMod = loadSqliteModule();
  const dbPath = findHighestSqliteFile(codexDir, "state");
  if (!sqliteMod || !dbPath) return map;

  let db: SqliteDbLike | null = null;
  try {
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT id, rollout_path, created_at, updated_at, source, cwd, title, name, archived, tokens_used, first_user_message, model, reasoning_effort, git_branch, preview, thread_source FROM threads${threadId ? " WHERE id = ?" : ""}`,
      )
      .all(...(threadId ? [threadId] : []));
    for (const raw of rows) {
      const id =
        typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
      if (!id) continue;
      map.set(id, raw as unknown as StateDbRow);
    }
  } catch {
    // 表结构变更或不可用时静默降级为纯 JSONL
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
  return map;
}

/**
 * 从 `thread_history_*.sqlite` 快速聚合各根线程的轮次、思考与工具调用计数。
 */
export async function readThreadHistoryAggregates(
  codexDir: string,
  resolveRootId: (segmentId: string) => string,
): Promise<Map<string, ThreadAggregateCounts>> {
  const aggMap = new Map<string, ThreadAggregateCounts>();
  const sqliteMod = loadSqliteModule();
  const dbPath = findHighestSqliteFile(codexDir, "thread_history");
  if (!sqliteMod || !dbPath) return aggMap;

  let db: SqliteDbLike | null = null;
  try {
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT thread_id, item_type, COUNT(*) as cnt FROM thread_items GROUP BY thread_id, item_type`,
      )
      .all();
    // 结果已经物化，无需在后续分片处理时继续持有数据库连接。
    db.close();
    db = null;

    const shouldYield = timeSlice();
    for (const row of rows) {
      if (shouldYield()) await yieldToIO();
      const segId =
        typeof row.thread_id === "string"
          ? row.thread_id.trim().toLowerCase()
          : "";
      if (!segId) continue;
      const rootId = resolveRootId(segId);
      const itemType = String(row.item_type || "");
      const count = Number(row.cnt || 0);
      if (!count) continue;

      let entry = aggMap.get(rootId);
      if (!entry) {
        entry = {
          turnCount: 0,
          userMessageCount: 0,
          modelMessageCount: 0,
          thoughtCount: 0,
          toolCallCount: 0,
        };
        aggMap.set(rootId, entry);
      }

      if (itemType === "userMessage") {
        entry.userMessageCount += count;
        entry.turnCount += count;
      } else if (itemType === "agentMessage") {
        entry.modelMessageCount += count;
      } else if (itemType === "reasoning") {
        entry.thoughtCount += count;
      } else if (
        itemType === "commandExecution" ||
        itemType === "fileChange" ||
        itemType === "mcpToolCall" ||
        itemType === "imageView" ||
        itemType === "subAgentActivity" ||
        itemType === "collabAgentToolCall"
      ) {
        entry.toolCallCount += count;
      }
    }
  } catch {
    // 忽略降级异常
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
  return aggMap;
}

/**
 * 利用 `thread_history_*.sqlite` 检索正文与可选思考摘要片段，失败时返回 `null` 触发回退扫描。
 */
export async function searchThreadHistorySqlite(
  codexDir: string,
  query: string,
  includeThoughts: boolean,
): Promise<SqliteSearchItemRow[] | null> {
  const sqliteMod = loadSqliteModule();
  const dbPath = findHighestSqliteFile(codexDir, "thread_history");
  if (!sqliteMod || !dbPath) return null;

  let db: SqliteDbLike | null = null;
  try {
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
    const escaped = query.replace(/[\\%_]/g, "\\$&");
    const allowedTypesSql = includeThoughts
      ? "'userMessage', 'agentMessage', 'reasoning'"
      : "'userMessage', 'agentMessage'";
    const rows = db
      .prepare(
        `SELECT ti.thread_id, ti.item_type, ti.item_json
         FROM thread_items ti
         WHERE ti.item_type IN (${allowedTypesSql})
           AND ti.item_json LIKE ? ESCAPE '\\'
         ORDER BY ti.created_at_ms DESC
         LIMIT 600`,
      )
      .all(`%${escaped}%`);
    // 结果已经物化，无需在后续分片处理时继续持有数据库连接。
    db.close();
    db = null;

    const results: SqliteSearchItemRow[] = [];
    const shouldYield = timeSlice();
    for (const row of rows) {
      if (shouldYield()) await yieldToIO();
      const segId = String(row.thread_id || "").toLowerCase();
      const itemType = String(row.item_type || "");
      if (itemType === "reasoning" && !includeThoughts) continue;
      if (
        itemType !== "userMessage" &&
        itemType !== "agentMessage" &&
        itemType !== "reasoning"
      ) {
        continue;
      }

      let text = String(row.item_json || "");
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        if (typeof parsed.text === "string") {
          text = parsed.text;
        } else if (Array.isArray(parsed.content)) {
          text = parsed.content
            .map((p) =>
              p && typeof p === "object"
                ? String((p as Record<string, unknown>).text || "")
                : "",
            )
            .join("\n");
        } else if (Array.isArray(parsed.summary)) {
          text = parsed.summary.map(String).join("\n");
        }
      } catch {
        // keep raw text
      }

      results.push({ segId, itemType, text });
    }
    return results;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}
