import { timeSlice, yieldToIO } from "../lib/index-refresh";
import { path, type ReaderIO } from "../lib/reader";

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

export interface CodexGlobalStateInfo {
  projectlessIds: Set<string>;
  titles: Map<string, string>;
}

const UUID_KEY_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function collectGlobalTitleMap(raw: unknown, out: Map<string, string>): void {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = k.trim().toLowerCase();
    if (!UUID_KEY_RE.test(id)) continue;
    if (typeof v === "string" && v.trim()) {
      out.set(id, v.trim());
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      const rec = v as Record<string, unknown>;
      const t =
        (typeof rec.title === "string" && rec.title.trim()) ||
        (typeof rec.name === "string" && rec.name.trim()) ||
        "";
      if (t) out.set(id, t);
    }
  }
}

/**
 * 只读解析 `.codex-global-state.json` 中的无工程线程列表（`projectless-thread-ids`）与标题缓存。
 */
export async function readCodexGlobalState(
  io: ReaderIO,
  codexDir: string,
): Promise<CodexGlobalStateInfo> {
  const projectlessIds = new Set<string>();
  const titles = new Map<string, string>();
  const statePath = path.join(codexDir, ".codex-global-state.json");
  if (!(await io.exists(statePath))) {
    return { projectlessIds, titles };
  }
  try {
    const cleaned = (await io.text(statePath)).replace(/\0+/g, "").trim();
    if (!cleaned) return { projectlessIds, titles };
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    const atom =
      parsed["electron-persisted-atom-state"] &&
      typeof parsed["electron-persisted-atom-state"] === "object"
        ? (parsed["electron-persisted-atom-state"] as Record<string, unknown>)
        : null;

    for (const listCandidate of [
      parsed["projectless-thread-ids"],
      atom?.["projectless-thread-ids"],
    ]) {
      if (!Array.isArray(listCandidate)) continue;
      for (const item of listCandidate) {
        if (typeof item === "string" && item.trim()) {
          projectlessIds.add(item.trim().toLowerCase());
        }
      }
    }

    for (const mapCandidate of [
      parsed["thread-titles"],
      parsed["custom-thread-titles"],
      atom?.["thread-titles"],
      atom?.["custom-thread-titles"],
    ]) {
      collectGlobalTitleMap(mapCandidate, titles);
    }
  } catch {
    // 忽略写入途中或损坏的客户端状态文件
  }
  return { projectlessIds, titles };
}

export async function findHighestSqliteFile(
  io: ReaderIO, codexDir: string,
  prefix: string,
): Promise<string | null> {
  try {
    const entries = await io.entries(codexDir);
    const re = new RegExp(`^${prefix}_(\\d+)\\.sqlite$`, "i");
    let best: { ver: number; filePath: string } | null = null;
    for (const entry of entries) {
      if (!entry.isFile) continue;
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

/**
 * 以严格只读模式读取 `state_*.sqlite` 的 `threads` 元数据表。
 */
export async function readStateDbThreads(io: ReaderIO, codexDir: string, threadId?: string): Promise<Map<string, StateDbRow>> {
  const map = new Map<string, StateDbRow>();
  const dbPath = await findHighestSqliteFile(io, codexDir, "state");
  if (!dbPath) return map;

  try {
    // 使用 SELECT * 兼容不同版本 state_*.sqlite 的列演进（如真实库无虚拟列 name / preview）。
    const rows = await io.query(dbPath, `SELECT * FROM threads${threadId ? " WHERE id = ?" : ""}`, threadId ? [threadId] : []);
    for (const raw of rows) {
      const id =
        typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
      if (!id) continue;
      map.set(id, raw as unknown as StateDbRow);
    }
  } catch {
    // 表结构变更或不可用时静默降级为纯 JSONL
  }
  return map;
}

/**
 * 从 `thread_history_*.sqlite` 快速聚合各根线程的轮次、思考与工具调用计数。
 */
export async function readThreadHistoryAggregates(
  io: ReaderIO, codexDir: string,
  resolveRootId: (segmentId: string) => string,
): Promise<Map<string, ThreadAggregateCounts>> {
  const aggMap = new Map<string, ThreadAggregateCounts>();
  const dbPath = await findHighestSqliteFile(io, codexDir, "thread_history");
  if (!dbPath) return aggMap;

  try {
    const rows = await io.query(dbPath, `SELECT thread_id, item_type, COUNT(*) as cnt FROM thread_items GROUP BY thread_id, item_type`, []);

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
  }
  return aggMap;
}

/**
 * 利用 `thread_history_*.sqlite` 检索正文与可选思考摘要片段，失败时返回 `null` 触发回退扫描。
 */
export async function searchThreadHistorySqlite(
  io: ReaderIO, codexDir: string,
  query: string,
  includeThoughts: boolean,
): Promise<SqliteSearchItemRow[] | null> {
  const dbPath = await findHighestSqliteFile(io, codexDir, "thread_history");
  if (!dbPath) return null;

  try {
    const escaped = query.replace(/[\\%_]/g, "\\$&");
    const allowedTypesSql = includeThoughts
      ? "'userMessage', 'agentMessage', 'reasoning'"
      : "'userMessage', 'agentMessage'";
    const rows = await io.query(dbPath, `SELECT ti.thread_id, ti.item_type, ti.item_json
         FROM thread_items ti
         WHERE ti.item_type IN (${allowedTypesSql})
           AND ti.item_json LIKE ? ESCAPE '\\'
         ORDER BY ti.created_at_ms DESC
         LIMIT 600`, [`%${escaped}%`]);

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
  }
}
