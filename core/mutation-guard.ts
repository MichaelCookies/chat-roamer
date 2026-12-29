import path from "node:path";
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// 进程内合并进行中的调用；短期回包缓存失效后只拒绝重放，不推断之前的操作失败。
const RESPONSE_TTL = 90_000;
const REQUEST_TTL = 24 * 3600_000;
const MAX_RESPONSES = 200;
interface Call {
  input: string;
  expires: number;
  response: Promise<unknown>;
}

export class MutationGuard {
  private readonly calls = new Map<string, Call>();
  constructor(private readonly dir: string) {}

  /** 先占位再调度。仅持久化请求标识与期限，不存入提问、回答或领取的正文。 */
  private reserve(key: string, now: number) {
    mkdirSync(this.dir, { recursive: true });
    const db = new DatabaseSync(path.join(this.dir, "mcp-requests.sqlite"));
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, expires INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS request_expiry ON requests(expires)`);
      db.prepare("DELETE FROM requests WHERE expires <= ?").run(now);
      const r = db.prepare("INSERT OR IGNORE INTO requests(id, expires) VALUES (?, ?)").run(key, now + REQUEST_TTL);
      if (!r.changes) throw new Error("重复请求：原操作可能已经执行，请先核对信箱，不要重新投递或领取。");
    } finally { db.close(); }
  }

  clearResponses() { this.calls.clear(); }

  run(key: string, input: string, invoke: () => Promise<unknown>): Promise<unknown> {
    const now = Date.now();
    for (const [id, call] of this.calls) if (call.expires <= now) this.calls.delete(id);
    const previous = this.calls.get(key);
    if (previous) {
      if (previous.input !== input) throw new Error("重复请求的参数或授权范围不一致，请核对原任务。");
      return previous.response;
    }
    this.reserve(key, now);
    const entry: Call = { input, expires: Infinity, response: Promise.resolve().then(invoke) };
    this.calls.set(key, entry);
    const finish = () => {
      entry.expires = Date.now() + RESPONSE_TTL;
      for (const [id, call] of this.calls) {
        if (this.calls.size <= MAX_RESPONSES) break;
        if (Number.isFinite(call.expires)) this.calls.delete(id);
      }
    };
    void entry.response.then(finish, finish);
    return entry.response;
  }
}
