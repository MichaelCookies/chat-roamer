import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { LocalMetaStore } from "../../server/meta-store";
import { AntigravityArchiveInstance } from "../support/reader-fixtures";
import { ClaudeArchiveInstance } from "../support/reader-fixtures";
import { CodexArchiveInstance } from "../support/reader-fixtures";
import { ReaderIO } from "../../plugins/lib/reader";
import { readSegmentHeader } from "../support/reader-fixtures";
import { fileStamp, sqliteStamp } from "../../server/providers/file-stamp";
import { summaryActivity } from "../../server/providers/activity";

const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const c = "33333333-3333-4333-8333-333333333333";
const sources = { codex: CodexArchiveInstance, claude: ClaudeArchiveInstance, antigravity: AntigravityArchiveInstance };
type Source = keyof typeof sources;

function temp(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-cold-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

function lines(...events: object[]) {
  return events.map((e) => JSON.stringify(e)).join("\n") + "\n";
}
const user = (text: string) => ({ type: "response_item", payload: {
  type: "message", role: "user", content: [{ type: "input_text", text }],
} });
function fixture(root: string, source: Source, id: string, text: string) {
  switch (source) {
    case "codex": return write(path.join(root, "sessions", `rollout-${id}.jsonl`),
      lines({ type: "session_meta", payload: { id } }, user(text)));
    case "claude": return write(path.join(root, "projects", "demo", `${id}.jsonl`),
      lines({ type: "user", message: { role: "user", content: text } }));
    case "antigravity": return write(path.join(root, "brain", id, ".system_generated", "logs", "transcript.jsonl"),
      lines({ type: "USER_INPUT", content: text }));
  }
}

// 把第一次扫描挂在实际扫描入口，不依靠模拟磁盘延迟或机器速度来判断先后顺序。
function holdFirstScan(instance: object, source: Source) {
  const name = { codex: "scanRolloutFiles", claude: "scanSessionFiles", antigravity: "scanAllRecords" }[source];
  const target = instance as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = target[name].bind(instance);
  let start!: () => void;
  let resume!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const stats = { calls: 0, concurrent: 0, peak: 0 };
  target[name] = async (...args) => {
    if (args[0]) return original(...args);
    const first = ++stats.calls === 1;
    stats.peak = Math.max(stats.peak, ++stats.concurrent);
    try {
      const result = await original(...args);
      if (first) { start(); await gate; }
      return result;
    } finally { stats.concurrent--; }
  };
  return { started, resume, stats };
}

for (const source of Object.keys(sources) as Source[]) {
  test(`${source} 详情可在整库扫描挂起时独立返回，未读取无关会话`, { timeout: 6000 }, async (t) => {
    const root = temp(t);
    fixture(root, source, a, "target");
    const unrelated = fixture(root, source, b, "unrelated");
    if (source === "codex") {
      const db = new DatabaseSync(path.join(root, "thread_history_1.sqlite"));
      db.exec("CREATE TABLE thread_items(thread_id, item_type)");
      db.close();
    }
    const instance = new sources[source](root, new LocalMetaStore(root));
    const scan = holdFirstScan(instance, source);
    const pending = instance.listConversations();
    await scan.started;
    const reads = t.mock.method(ReaderIO.prototype, "text");
    const statements = t.mock.method(DatabaseSync.prototype, "prepare");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const started = performance.now();
      const detail = await Promise.race([
        instance.getConversation(a),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("详情等待了整库扫描")), 2500);
        }),
      ]);
      t.diagnostic(`单篇直达 ${Math.round(performance.now() - started)} ms`);
      assert.equal(detail?.messages[0].text, "target");
      assert.equal(reads.mock.calls.some((call) => unrelated.replaceAll("\\", "/").endsWith(String(call.arguments[0]))), false);
      assert.equal(statements.mock.calls.some((call) => /GROUP BY/i.test(String(call.arguments[0]))), false);
      assert.equal(scan.stats.calls, 1);
    } finally {
      clearTimeout(timer);
      scan.resume();
      await pending;
    }
    if (source === "codex") assert.ok(statements.mock.calls.some((call) => /GROUP BY/i.test(String(call.arguments[0]))));
  });

  test(`${source} 并发强刷合并到一轮尾随扫描，换根后旧扫描不得发布`, async (t) => {
    const root = temp(t);
    const next = temp(t);
    fixture(root, source, a, "old");
    fixture(next, source, b, "new");
    const instance = new sources[source](root, new LocalMetaStore(root));
    const first = holdFirstScan(instance, source);
    const initial = instance.listConversations();
    await first.started;
    const more = Array.from({ length: 12 }, (_, i) => instance.listConversations(i % 2 ? { refresh: true } : { live: true }));
    first.resume();
    await Promise.all([initial, ...more]);
    assert.equal(first.stats.peak, 1);
    assert.equal(first.stats.calls, 2);
    const late = holdFirstScan(instance, source);
    const pending = instance.listConversations({ refresh: true });
    await late.started;
    try {
      const updated = await instance.setRootDir(next);
      assert.deepEqual(updated.items.map((m) => m.id), [b]);
    } finally { late.resume(); }
    assert.deepEqual((await pending).items.map((m) => m.id), [b]);
    assert.deepEqual((await instance.listConversations()).items.map((m) => m.id), [b]);
    assert.equal((await instance.getConversation(b))?.messages[0].text, "new");
    assert.equal(await instance.getConversation(a), null);
  });

  test(`${source} 探活读取变动日志尾部，不调用详情加载`, async (t) => {
    const root = temp(t);
    const file = fixture(root, source, a, "target");
    const instance = new sources[source](root, new LocalMetaStore(root));
    const item = (await instance.listConversations()).items[0];
    const get = t.mock.method(instance, "getConversation");
    const event = {
      codex: { type: "event_msg", payload: { type: "task_complete" } },
      claude: { type: "result" }, antigravity: { type: "PLANNER_RESPONSE", content: "done" },
    }[source];
    fs.appendFileSync(file, lines(event));
    assert.equal((await summaryActivity(instance, item))?.activityState, "idle");
    assert.equal(get.mock.callCount(), 0);
  });
}

// 父文件只有自己的 UUID，不能被仅筛选子线程的目录扫描找到。
test("Codex 跨根补齐压缩父段，按历史截断，父段和 session_index 改动使详情失效", async (t) => {
  const root = temp(t);
  const parentFile = path.join(root, "archived_sessions", `${b}.jsonl.zst`);
  const parent = (text: string) => lines({ type: "session_meta", payload: { id: b } }, user(text));
  const writeParent = (text: string) => write(parentFile, zstdCompressSync(Buffer.from(parent(text) + lines(user("hidden")))));
  writeParent("before");
  write(path.join(root, "sessions", `${a}_${c}.jsonl`), lines({ type: "session_meta", payload: {
    id: c, history_base: { thread_id: b, end_byte_offset: Buffer.byteLength(parent("before")) },
  } }, user("child")));
  const session = path.join(root, "session_index.jsonl");
  write(session, lines({ id: a, thread_name: "First" }));
  const instance = new CodexArchiveInstance(root, new LocalMetaStore(root));
  const detail = await instance.getConversation(a);
  assert.equal(detail?.title, "First");
  assert.deepEqual(detail?.messages.map((m) => m.text), ["before", "child"]);
  writeParent("second");
  fs.utimesSync(parentFile, new Date(1000), new Date(1000));
  assert.deepEqual((await instance.getConversation(a))?.messages.map((m) => m.text), ["second", "child"]);
  fs.appendFileSync(session, lines({ id: a, thread_name: "Renamed" }));
  assert.equal((await instance.getConversation(a))?.title, "Renamed");
});

test("Codex 读取压缩首行后停止，不解压后续帧；普通多段选头不整段读取", async (t) => {
  const root = temp(t);
  const head = lines({ type: "session_meta", payload: { id: a, cwd: "demo" } });
  const file = write(path.join(root, "header.zst"), Buffer.concat([zstdCompressSync(Buffer.from(head)), Buffer.from("invalid frame")]));
  assert.equal((await readSegmentHeader(file, true))?.cwd, "demo");
  fixture(root, "codex", a, "first");
  write(path.join(root, "sessions", `${a}_${b}.jsonl`), lines({ type: "session_meta", payload: { id: b } }, user("last")));
  const instance = new CodexArchiveInstance(root, new LocalMetaStore(root));
  const reads = t.mock.method(ReaderIO.prototype, "text");
  const item = (await instance.listConversations()).items[0];
  await instance.probeActivity(item);
  assert.equal(reads.mock.calls.some((call) => String(call.arguments[0]).endsWith(".jsonl")), false);
});

test("Claude 冷读复合子会话 ID，独立标题改动可见", async (t) => {
  const root = temp(t);
  fixture(root, "claude", a, "parent");
  const dir = path.join(root, "projects", "demo", a);
  write(path.join(dir, "subagents", "agent-1.jsonl"), lines({ type: "user", message: { role: "user", content: "child" } }));
  const instance = new ClaudeArchiveInstance(root, new LocalMetaStore(root));
  assert.equal((await instance.getConversation(`${a}__agent-1`))?.messages[0].text, "child");
  await instance.listConversations();
  write(path.join(dir, "custom-title.json"), JSON.stringify({ customTitle: "Revised" }));
  assert.equal((await instance.getConversation(a))?.title, "Revised");
});

test("Antigravity 详情 LRU 淘汰后摘要仍命中，只有 DB 标题与渠道变化也重新投影", async (t) => {
  const root = temp(t);
  // 超过详情 LRU 的 200 个条目上限，重扫时不能让按顺序访问把全部详情再次逐出。
  const ids = [a, ...Array.from({ length: 200 }, (_, i) => `archive-${i}`)];
  for (const id of ids) fixture(root, "antigravity", id, "body");
  const db = new DatabaseSync(path.join(root, "conversation_summaries.db"));
  try {
    db.exec(`CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT, source TEXT);
      INSERT INTO conversation_summaries VALUES('${a}', 'Initial', 'IDE')`);
    const instance = new AntigravityArchiveInstance(root, new LocalMetaStore(root));
    const first = await instance.listConversations();
    assert.equal(first.items.length, ids.length);
    const { detailCache } = instance as unknown as { detailCache: { size: number; delete(key: string): void } };
    assert.ok(detailCache.size < ids.length);
    detailCache.delete(a);
    const reads = t.mock.method(ReaderIO.prototype, "text");
    assert.equal((await instance.listConversations({ refresh: true })).items.length, ids.length);
    assert.equal(reads.mock.calls.length, 0);
    assert.equal((await instance.getConversation(a))?.title, "Initial");
    db.exec(`UPDATE conversation_summaries SET title='Renamed', source='CLI' WHERE conversation_id='${a}'`);
    const updated = await instance.getConversation(a);
    assert.equal(updated?.title, "Renamed");
    assert.equal(updated?.clientChannel, "cli");
    const list = await instance.listConversations({ refresh: true });
    assert.equal(list.items.find((row) => row.id === a)?.title, "Renamed");
    assert.equal(reads.mock.calls.length, 2);
  } finally { db.close(); }
});

test("Codex 10 秒后仍复用未变动索引，WAL 独立提交后重算聚合", async (t) => {
  const root = temp(t);
  fixture(root, "codex", a, "one");
  const file = path.join(root, "thread_history_1.sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
      CREATE TABLE thread_items(thread_id TEXT, item_type TEXT);
      INSERT INTO thread_items VALUES ('${a}', 'userMessage')`);
    const instance = new CodexArchiveInstance(root, new LocalMetaStore(root));
    const first = await instance.listConversations();
    const internals = instance as unknown as { index: { snapshot: { builtAt: number } } };
    const stamp = fileStamp(file);
    const wal = sqliteStamp(file);
    const observer = await instance.io.watch(instance.io.root + "/" + path.basename(file));
    assert.ok(observer);
    try {
      internals.index.snapshot.builtAt -= 11_000;
      const sql = t.mock.method(DatabaseSync.prototype, "prepare");
      await instance.listConversations();
      assert.equal(sql.mock.calls.some((call) => /GROUP BY/i.test(String(call.arguments[0]))), false);
      db.exec(`INSERT INTO thread_items VALUES ('${a}', 'userMessage')`);
      assert.equal(await observer(), true);
      assert.equal(fileStamp(file), stamp);
      assert.notEqual(sqliteStamp(file), wal);
      const next = await instance.listConversations();
      assert.equal(next.items[0].stats.userMessageCount, first.items[0].stats.userMessageCount + 1);
    } finally { await observer(); }
  } finally { db.close(); }
});


test("Antigravity 直达合并两个根的同 ID 资料，支持仅有 FTS 的旧会话", async (t) => {
  const root = temp(t);
  const ide = path.join(root, "antigravity");
  const cli = path.join(root, "antigravity-cli");
  fixture(ide, "antigravity", a, "from IDE");
  const log = fixture(cli, "antigravity", a, "from CLI");
  write(path.join(path.dirname(log), "transcript_full.jsonl"), lines({ type: "USER_INPUT", content: "full" }));
  const db = new DatabaseSync(path.join(ide, "conversation_summaries.db"));
  try {
    db.exec(`CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT);
      INSERT INTO conversation_summaries VALUES ('${a}', 'IDE title');
      CREATE TABLE conversations_fts(conversation_id TEXT, user_body TEXT, agent_body TEXT);
      INSERT INTO conversations_fts VALUES ('${b}', 'old prompt', 'old response')`);
  } finally { db.close(); }
  const instance = new AntigravityArchiveInstance(ide, new LocalMetaStore(root));
  const detail = await instance.getConversation(`conversation://${a}`);
  assert.equal(detail?.title, "IDE title");
  assert.equal(detail?.clientChannel, "cli");
  assert.equal(detail?.messages[0].text, "full");
  assert.equal((await instance.getConversation(b))?.messages[0].text, "old prompt");
  assert.equal(await instance.getConversation("../invalid"), null);
});
