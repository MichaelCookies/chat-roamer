import { DatabaseSync } from "node:sqlite";

export interface SandboxedSearchIndexApi {
  /** 委托宿主管理该插件的 FTS5 增量索引与缓存（无需插件自建 SQLite 写入） */
  upsertDocuments(docs: Array<{ id: string; stamp: string; title: string; body: string }>): Promise<void>;
  removeMissingIds(validIds: string[]): Promise<void>;
  search(query: string, limit?: number): Promise<Array<{ id: string; rank: number }>>;
}

/** 每个实例独占内存索引。切换目录、撤权或重载时，旧会话不会被下一个实例检索到。 */
export class SearchIndex implements SandboxedSearchIndexApi {
  private readonly db = new DatabaseSync(":memory:");

  constructor() {
    this.db.exec(`
      CREATE VIRTUAL TABLE docs USING fts5(title, body, tokenize='trigram');
      CREATE TABLE files (id TEXT UNIQUE NOT NULL, stamp TEXT NOT NULL);
    `);
  }

  private transaction(update: () => void) {
    this.db.exec("BEGIN");
    try {
      update();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async upsertDocuments(docs: Array<{ id: string; stamp: string; title: string; body: string }>) {
    if (!Array.isArray(docs)) throw new Error("无效的索引文档");
    this.transaction(() => {
      const upsert = this.db.prepare(`INSERT INTO files(id, stamp) VALUES (?, ?)
        ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp WHERE stamp <> excluded.stamp RETURNING rowid`);
      const write = this.db.prepare("INSERT OR REPLACE INTO docs(rowid, title, body) VALUES (?, ?, ?)");
      for (const { id, stamp, title, body } of docs) {
        if (![id, stamp, title, body].every(v => typeof v === "string")) throw new Error("索引字段必须为字符串");
        const changed = upsert.get(id, stamp);
        if (changed) write.run(changed.rowid, title.toLowerCase(), body.toLowerCase());
      }
    });
  }

  async removeMissingIds(validIds: string[]) {
    if (!Array.isArray(validIds) || validIds.some(id => typeof id !== "string")) throw new Error("无效的索引 ID");
    const keep = new Set(validIds);
    this.transaction(() => {
      const remove = this.db.prepare("DELETE FROM files WHERE rowid=?");
      const unindex = this.db.prepare("DELETE FROM docs WHERE rowid=?");
      for (const row of this.db.prepare("SELECT rowid, id FROM files").all()) {
        if (!keep.has(String(row.id))) {
          unindex.run(row.rowid);
          remove.run(row.rowid);
        }
      }
    });
  }

  async search(query: string, limit = 100) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("无效的检索上限");
    const q = query.trim().toLowerCase();
    if (!q || !limit) return [];
    // FTS5 trigram 需要三个码点。短词与超长词按字面量匹配，避免吞掉中文或当作查询语法。
    const indexed = q.length <= 1024 && [...q].length >= 3 && !q.includes("\0");
    const rows = indexed
      ? this.db.prepare(`SELECT id, rank FROM docs JOIN files ON files.rowid=docs.rowid
          WHERE docs MATCH ? ORDER BY rank LIMIT ?`).all(`"${q.replaceAll('"', '""')}"`, limit)
      : this.db.prepare(`SELECT id, 0 AS rank FROM docs JOIN files ON files.rowid=docs.rowid
          WHERE instr(title, ?) OR instr(body, ?) LIMIT ?`).all(q, q, limit);
    return rows.map(row => ({ id: String(row.id), rank: Number(row.rank) }));
  }

  dispose() { this.db.close(); }
}
