import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { buildSync } from "esbuild";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { PluginHost, type PluginHostOptions } from "../core/plugin-host";
import { DEFAULT_PLUGIN_ICON, sanitizePluginSvg, validatePluginManifest, type PluginManifest } from "../core/plugin-manifest";
import { createPluginToolbox } from "../core/plugin-toolbox";
import { createArchiveHttpServerWithContext } from "../server/index";
import { ContextMailbox } from "../server/mailbox";
import { McpConfigStore } from "../server/mcp-config";
import { AiStudioSourcePlugin } from "../server/providers/aistudio";
import { SourcePluginRegistry } from "../server/providers/registry";
import { encodeConversationId, parseAiStudioJson } from "../shared/providers/aistudio-parser";
import type { ArchiveListResponse, ConversationDetail, ConversationSummary, SearchHit } from "../shared/types";

function fixture(t: TestContext) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-sandbox-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const root = path.join(dataDir, "archive");
  fs.mkdirSync(root);
  const builtinDir = path.join(dataDir, "builtin");
  fs.cpSync(path.resolve("dist/plugins"), builtinDir, { recursive: true });
  const manifest = validatePluginManifest(JSON.parse(fs.readFileSync(path.join(builtinDir, "aistudio/manifest.json"), "utf8")));
  function external(id: string, code: string, fields: Partial<PluginManifest> = {}) {
    const dir = path.join(dataDir, "plugins", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ ...manifest, id, ...fields }));
    fs.writeFileSync(path.join(dir, "main.js"), code);
    return dir;
  }
  function start(options: Partial<PluginHostOptions> = {}) {
    const host = new PluginHost({ dataDir, builtinDir, ...options });
    t.after(() => host.dispose());
    return host;
  }
  return { dataDir, root, builtinDir, manifest, external, start };
}

const filename = "中文_ 测试.json";
const id = encodeConversationId(filename);
function archive(answer = "一个中文答案：Hello needle!") {
  return JSON.stringify({
    runSettings: { model: "models/gemini-2.5-pro" },
    chunkedPrompt: { chunks: [
      { role: "user", text: "检索这个 Needle", tokenCount: 5 },
      { role: "model", isThought: true, text: "私密分析secret", tokenCount: 3 },
      { role: "model", text: answer, tokenCount: 10, grounding: {
        webSearchQueries: ["检索词"], groundingSources: [{ referenceNumber: 1, title: "引文", uri: "https://example.org/doc" }],
      } },
    ] },
  });
}

test("清单严格校验固定入口、权限、互斥字段和嵌套选项，SVG 仅允许静态几何图形", t => {
  const { manifest, builtinDir } = fixture(t);
  for (const patch of [{ schemaVersion: 2 }, { id: "../outside" }, { id: "constructor" }, { main: "../other.js" },
    { permissions: ["read_sessions", "read_sessions"] }, { permissions: ["network"] }, { kind: "exporter" },
    { sourceCapabilities: { supportsDeepLink: 1 } }, { sourceCapabilities: { bad: true } }, { rootDir: "C:/" },
    { homepage: "javascript:test" }, { defaultEnabled: "true" }, { title: "" }]) {
    assert.throws(() => validatePluginManifest({ ...manifest, ...patch }));
  }
  const exporter = validatePluginManifest(JSON.parse(fs.readFileSync(path.join(builtinDir, "export-markdown/manifest.json"), "utf8")));
  const spec = exporter.exporterSpec!;
  assert.throws(() => validatePluginManifest({ ...exporter, exporterSpec: { ...spec, options: [...spec.options!, ...spec.options!] } }));
  assert.throws(() => validatePluginManifest({ ...exporter, exporterSpec: { ...spec, fileExtension: "../file" } }));
  for (const svg of ['<svg onload="x()"/>', '<svg><script/></svg>', '<svg><image href="https://example.org"/></svg>',
    '<svg><path fill="url(http://example.org)"/></svg>', '<svg><a href="javascript:bad"/></svg>',
    '<svg><foreignObject/></svg>', '<!DOCTYPE svg><svg/>', '<svg><path></svg>', '<svg viewBox="0 0 1 2"/>']) {
    assert.equal(sanitizePluginSvg(svg), null, svg);
  }
  assert.match(sanitizePluginSvg('<svg viewBox="0 0 24 24"><path d="M1 2Z"/></svg>')!, /<path/);
});

test("沙箱禁用宿主全局、动态代码和外部模块，CJS 与 ESM 共用加载边界", async t => {
  const { start, external, root } = fixture(t);
  const blocked = ["require", "process", "global", "Buffer", "fs", "child_process", "http", "https", "net", "dgram", "fetch", "WebSocket"];
  external("probe", `exports.readDetail = async (ctx, key) => {
    if (key === 'import') return import('node:fs');
    if (key === 'eval') return Function('return 1')();
    if (key === 'require') return require('node:fs');
    if (key === 'process') return process.pid;
    if (key === 'fetch') return fetch('');
    if (key === 'wrapper') return ctx.fs.stat.constructor('return 1')();
    return ${JSON.stringify(blocked)}.map(k => typeof globalThis[k]);
  }`);
  external("esm", "export function readDetail(ctx) { return ctx.pluginId; }");
  external("link", "import fs from 'node:fs'; export function readDetail() { return !!fs; }");
  const host = start();
  host.setRootDir("probe", root);
  assert.deepEqual(await host.invoke("probe", "readDetail"), blocked.map(() => "undefined"));
  for (const key of ["require", "process", "fetch"]) await assert.rejects(host.invoke("probe", "readDetail", key), /not defined/);
  for (const key of ["eval", "wrapper"]) await assert.rejects(host.invoke("probe", "readDetail", key), /Code generation/);
  await assert.rejects(host.invoke("probe", "readDetail", "import"), /禁止动态加载/);
  await assert.rejects(host.invoke("link", "readDetail"), /禁止动态加载/);
  assert.equal(await host.invoke("esm", "readDetail"), "esm");
});

test("初始化死循环在限时内终止，热重载回收待执行定时器与未完成请求", { timeout: 7000 }, async t => {
  const { external, start } = fixture(t);
  external("spin", "while(true) {}");
  const dir = external("timer", `exports.readDetail = async ctx => {
    setTimeout(() => ctx.log('info', 'late'), 200);
    ctx.log('info', 'started');
    return new Promise(() => {});
  }`);
  const logs: string[] = [];
  let signal!: () => void;
  const started = new Promise<void>(resolve => { signal = resolve; });
  const host = start({ timeout: 100, log: (_, m) => { logs.push(m); signal(); } });
  await assert.rejects(host.invoke("spin", "readDetail"), /timed out|超时/);
  const task = assert.rejects(host.invoke("timer", "readDetail"), /卸载/);
  await started;
  fs.writeFileSync(path.join(dir, "main.js"), "exports.readDetail = () => 'new'");
  host.reloadPlugin("timer");
  await task;
  assert.equal(await host.invoke("timer", "readDetail"), "new");
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual(logs, ["started"]);
  host.dispose();
  await assert.rejects(host.invoke("timer", "readDetail"), /关闭/);
});

test("受控文件与 SQLite 拒绝越界、目录联接和写操作，查询成功或失败均关闭句柄", async t => {
  const { root, manifest, dataDir } = fixture(t);
  const box = createPluginToolbox({ rootDir: root, manifest, grantedPermissions: ["read_sessions"] });
  t.after(() => box.dispose());
  const files = box.ctx.fs!;
  const outside = path.join(dataDir, "other");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "private"), "private");
  fs.symlinkSync(outside, path.join(root, "jump"), process.platform === "win32" ? "junction" : "dir");
  fs.writeFileSync(path.join(root, "text"), "hello\nworld\n");
  assert.deepEqual(await files.readTailLines("text", 1), ["world"]);
  assert.deepEqual([...(await files.readBytes("text", 1, 2))], [101, 108]);
  await assert.rejects(files.readText("text", 2));
  for (const rel of ["../other/private", "..\\other\\private", "jump/private", path.join(outside, "private"), "C:private"]) {
    await assert.rejects(files.readText(rel), /根目录/);
    await assert.rejects(files.stat(rel), /根目录/);
    await assert.rejects(box.ctx.sqlite!.queryReadOnly(rel, "SELECT 1"), /根目录/);
  }
  await assert.rejects(files.readdir("jump"), /根目录/);
  const db = new DatabaseSync(path.join(root, "demo.db"));
  try { db.exec("CREATE TABLE files (name TEXT); INSERT INTO files VALUES ('ok')"); }
  finally { db.close(); }
  const close = t.mock.method(DatabaseSync.prototype, "close");
  const query = box.ctx.sqlite!.queryReadOnly;
  assert.equal((await query("demo.db", "SELECT name FROM files WHERE name=?", ["ok"]))[0].name, "ok");
  await assert.rejects(query("demo.db", "SELECT * FROM missing"));
  assert.equal(close.mock.callCount(), 2);
  for (const sql of ["DELETE FROM files", "ATTACH 'other' AS other", "SELECT 1; DELETE FROM files", "PRAGMA query_only=OFF"]) {
    await assert.rejects(query("demo.db", sql), /只读/);
  }
});

test("外部插件不能覆盖内置 ID，授权、撤权和停用都作用于已加载的沙箱", async t => {
  const { external, root, start } = fixture(t);
  external("aistudio", "throw Error('override')");
  external("bad", "", { id: "aistudio" });
  const dir = external("third", `exports.readDetail = async ctx => ({
    cli: ctx.cli && (await ctx.cli.probeAvailable('test')).available,
    config: ctx.config && (await ctx.config.inspectUserHomeFile('test')).exists,
    files: !!ctx.fs, sqlite: !!ctx.sqlite, index: !!ctx.searchIndex,
  });`, { permissions: ["read_sessions", "spawn_cli", "edit_client_config"] });
  fs.writeFileSync(path.join(dir, "icon.svg"), '<svg onload="bad()"/>');
  const host = start({
    cli: { probeAvailable: async () => ({ available: true }) },
    config: { inspectUserHomeFile: async () => ({ exists: true }) },
  });
  assert.equal(host.listPlugins().find(p => p.id === "aistudio")?.origin, "builtin");
  assert.equal(host.getIcon("third"), DEFAULT_PLUGIN_ICON);
  assert.match(host.listErrors()[0].error, /ID/);
  host.setRootDir("third", root);
  const low = { files: true, sqlite: true, index: true };
  assert.deepEqual(await host.invoke("third", "readDetail"), low);
  await assert.rejects(host.invoke("third", "probeActivity"), /授权/);
  assert.throws(() => host.setPermission("third", "live_status", true), /未声明/);
  host.setPermission("third", "spawn_cli", true);
  host.setPermission("third", "edit_client_config", true);
  assert.deepEqual(await host.invoke("third", "readDetail"), { ...low, cli: true, config: true });
  host.setPermission("third", "spawn_cli", false);
  host.setPermission("third", "edit_client_config", false);
  assert.deepEqual(await host.invoke("third", "readDetail"), low);
  host.setPermission("third", "read_sessions", false);
  await assert.rejects(host.invoke("third", "readDetail"), /授权/);
  host.setEnabled("third", false);
  await assert.rejects(host.invoke("third", "readDetail"), /停用/);
});

test("没有读取权限的导出插件无法访问会话文件、SQLite 或宿主索引", async t => {
  const { builtinDir, external, root, start } = fixture(t);
  const exporter = validatePluginManifest(JSON.parse(fs.readFileSync(path.join(builtinDir, "export-markdown/manifest.json"), "utf8")));
  external("restricted", `exports.exportConversation = ctx =>
    [ctx.fs, ctx.sqlite, ctx.searchIndex, ctx.cli, ctx.config].map(value => typeof value);`, { ...exporter,
      id: "restricted", sourceCapabilities: undefined, defaultDirHint: undefined });
  const host = start();
  host.setRootDir("restricted", root);
  assert.deepEqual(await host.invoke("restricted", "exportConversation"), Array(5).fill("undefined"));
});

test("同体积同修改时间的归档强刷后摘要、详情和全文索引一致", async t => {
  const { root, start } = fixture(t);
  const file = path.join(root, filename);
  const write = (text: string) => {
    fs.writeFileSync(file, archive(text));
    fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
  };
  const host = start();
  host.setRootDir("aistudio", root);
  write("旧的内容");
  const search = (q: string) => host.invoke<SearchHit[]>("aistudio", "searchConversations", q);
  assert.equal((await search("旧的内容")).length, 1);
  write("新的内容");
  await host.invoke("aistudio", "scanSummaries", { refresh: true });
  assert.equal((await search("新的内容")).length, 1);
  assert.equal((await search("旧的内容")).length, 0);
  assert.equal((await host.invoke<ConversationDetail>("aistudio", "readDetail", id)).messages.at(-1)?.text, "新的内容");
});

test("清单校验失败不会让新脚本继承旧实例权限，修复后可以继续热重载", async t => {
  const { external, start } = fixture(t);
  const dir = external("reload", "exports.readDetail = () => 'old'");
  const host = start();
  const file = path.join(dir, "manifest.json");
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, "{}");
  fs.writeFileSync(path.join(dir, "main.js"), "exports.readDetail = () => 'new'");
  assert.throws(() => host.reloadPlugin("reload"), /schemaVersion/);
  assert.equal(await host.invoke("reload", "readDetail"), "old");
  assert.equal(host.listErrors()[0].id, "reload");
  fs.writeFileSync(file, original);
  host.reloadPlugin("reload");
  assert.equal(await host.invoke("reload", "readDetail"), "new");
  assert.deepEqual(host.listErrors(), []);
});

test("两个单包在 VM 解析、增量检索、导出，切换目录与重载清空旧缓存", async t => {
  const { start, root, dataDir, builtinDir } = fixture(t);
  for (const plugin of ["aistudio", "export-markdown"]) {
    const dir = path.join(builtinDir, plugin);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["icon.svg", "main.js", "manifest.json"]);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, "main.js"), "utf8"), /\b(?:require|import)\s*\(|\bnode:/);
  }
  const file = path.join(root, filename);
  fs.writeFileSync(file, archive());
  fs.writeFileSync(path.join(root, "broken.json"), "{oops");
  fs.writeFileSync(path.join(root, ".hidden"), archive());
  const host = start();
  host.setRootDir("aistudio", root);
  const list = await host.invoke<{ summary: ConversationSummary }[]>("aistudio", "scanSummaries");
  assert.deepEqual(list.map(i => i.summary.id), [id]);
  const detail = await host.invoke<ConversationDetail>("aistudio", "readDetail", id);
  const stat = fs.statSync(file);
  const original = parseAiStudioJson(archive(), { filename, sizeBytes: stat.size, updatedAt: new Date(stat.mtimeMs).toISOString() });
  assert.deepEqual(detail, JSON.parse(JSON.stringify(original)));
  const search = (q: string, includeThoughts = false) => host.invoke<SearchHit[]>("aistudio", "searchConversations", q, { includeThoughts });
  assert.equal((await search("NEEDLE"))[0].totalMatches, 2);
  assert.equal((await search("中文"))[0].totalMatches, 2);
  assert.equal((await search("个中文答"))[0].totalMatches, 1);
  assert.deepEqual(await search("secret"), []);
  assert.equal((await search("secret", true))[0].matches[0].inThought, true);
  assert.deepEqual(await search('" OR *'), []);
  const md = await host.exportConversation("export-markdown", detail);
  assert.equal(md.suggestedFilename, "中文_ 测试.md");
  assert.ok(md.content.includes("私密分析secret") && md.content.includes("引文") && md.content.includes("**来源**"));
  const stripped = await host.exportConversation("export-markdown", detail, { includeThoughts: false, includeMetadata: false, includeGrounding: false });
  assert.doesNotMatch(stripped.content, /secret|引文|\*\*来源\*\*/);
  await assert.rejects(host.exportConversation("export-markdown", detail, { includeThoughts: "true" }), /选项/);
  fs.writeFileSync(file, archive("全新答案"));
  assert.deepEqual(await search("Hello"), []);
  assert.equal((await search("全新答案")).length, 1);
  fs.unlinkSync(file);
  assert.deepEqual(await search("全新答案"), []);
  const nextDir = path.join(dataDir, "next");
  fs.mkdirSync(nextDir);
  fs.writeFileSync(path.join(nextDir, filename), archive("其他目录"));
  host.setRootDir("aistudio", nextDir);
  host.reloadPlugin("aistudio");
  host.reloadPlugin("export-markdown");
  assert.equal((await search("其他目录")).length, 1);
  assert.deepEqual(await host.exportConversation("export-markdown", detail), md);
});

test("真实回环 HTTP 与 MCP 沿用原 ID、旧批注和隐私范围，目录切换与插件状态一致", async t => {
  const { dataDir, root, start } = fixture(t);
  fs.writeFileSync(path.join(root, filename), archive());
  fs.writeFileSync(path.join(dataDir, "meta.json"), JSON.stringify({ conversations: { [filename]: { note: "旧批注" } } }));
  const pluginHost = start();
  const registry = new SourcePluginRegistry([AiStudioSourcePlugin], { dataDir, pluginHost, env: { AISTUDIO_ARCHIVE_DIR: root } });
  const config = new McpConfigStore(dataDir);
  await config.updateConfig({ enabled: true, exposedSources: ["aistudio"], privacy: { allowThoughts: false } });
  const { server } = createArchiveHttpServerWithContext({
    dataDir, userHome: dataDir, registry, mailbox: new ContextMailbox(dataDir), mcpConfigStore: config, serveStatic: false, port: 0,
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const request = (url: string, body?: unknown, method = body ? "POST" : "GET") => fetch(base + url, {
    method, headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(body),
  });
  const getJson = async <T>(url: string, body?: unknown) => {
    const response = await request(url, body);
    assert.equal(response.status, 200, url);
    return await response.json() as T;
  };
  const getPlugins = () => getJson<ReturnType<SourcePluginRegistry["listPackages"]>>("/api/plugins");
  const getExporters = () => getJson<{ exporters: ReturnType<PluginHost["listExporters"]> }>("/api/exporters");
  const source = "/api/sources/aistudio";
  const item = `${source}/conversations/${id}`;
  const run = "/api/exporters/export-markdown/run";
  try {
    const plugins = (await getPlugins()).plugins;
    assert.deepEqual(plugins.map(p => p.id).sort(), ["aistudio", "export-markdown"]);
    const svg = await request("/api/plugins/aistudio/icon.svg");
    assert.match(svg.headers.get("content-type")!, /image\/svg/);
    assert.notEqual(await svg.text(), DEFAULT_PLUGIN_ICON);
    assert.equal((await request("/api/plugins/unknown/icon.svg")).status, 404);
    assert.equal((await getExporters()).exporters[0].id, "export-markdown");
    const list = await getJson<ArchiveListResponse>(`${source}/conversations`);
    assert.equal(list.items[0].meta.note, "旧批注");
    assert.equal(list.totals.tokens, 18);
    assert.equal((await request(`${item}/meta`, { starred: true }, "PATCH")).status, 200);
    const detail = await getJson<ConversationDetail>(item);
    assert.equal(detail.meta.starred, true);
    assert.equal(detail.meta.note, "旧批注");
    assert.equal((await getJson<{ hits: SearchHit[] }>(`${source}/search?q=needle`)).hits[0].totalMatches, 2);
    const output = await getJson<{ content: string }>(run, { source: "aistudio", conversationId: id });
    assert.match(output.content, /一个中文答案/);
    assert.deepEqual(await (await request(run, { detail })).json(), output);
    assert.equal((await request(run, {})).status, 400);
    const mcp = async (name: string, args: object) => {
      const response = await request("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { source: "aistudio", ...args } } });
      const json = await response.json() as { result: { content: { text: string }[] } };
      return JSON.parse(json.result.content[0].text);
    };
    assert.equal((await mcp("archive_search", { query: "secret", includeThoughts: true })).totalMatched, 0);
    assert.equal((await mcp("archive_search", { query: "needle" })).totalMatched, 1);
    const read = await mcp("archive_read_conversation", { idOrUri: id, includeThoughts: true });
    assert.match(JSON.stringify(read), /一个中文答案/);
    assert.doesNotMatch(JSON.stringify(read), /私密分析secret/);
    const next = path.join(dataDir, "next");
    fs.mkdirSync(next);
    assert.equal((await request(source, { rootDir: next }, "PATCH")).status, 200);
    assert.equal((await request(item)).status, 404);
    assert.equal((await request(source, { enabled: false }, "PATCH")).status, 200);
    assert.equal((await request(item)).status, 403);
    assert.equal((await getPlugins()).plugins.find(p => p.id === "aistudio")?.enabled, false);
    pluginHost.setEnabled("export-markdown", false);
    assert.equal((await request(run, { detail })).status, 404);
    assert.deepEqual((await getExporters()).exporters, []);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("独立构建入口在 Node 和 Electron 的服务 Worker 内加载插件、检索并导出", t => {
  const { dataDir, root, builtinDir } = fixture(t);
  fs.writeFileSync(path.join(root, filename), archive());
  const output = path.join(dataDir, "dist/server");
  buildSync({ entryPoints: ["server/index.ts"], bundle: true, format: "esm", platform: "node", target: "node22",
    mainFields: ["module", "main"], outfile: path.join(output, "index.mjs") });
  fs.copyFileSync("dist/server/plugin-worker.mjs", path.join(output, "plugin-worker.mjs"));
  fs.cpSync(builtinDir, path.join(dataDir, "dist/plugins"), { recursive: true });
  const entry = path.join(dataDir, "exercise.mjs");
  fs.writeFileSync(entry, `
    import assert from 'node:assert/strict';
    import { isMainThread, Worker } from 'node:worker_threads';
    if (isMainThread) {
      const worker = new Worker(new URL(import.meta.url));
      await new Promise((resolve, reject) => {
        worker.on('error', reject);
        worker.on('exit', code => code ? reject(new Error('服务退出 ' + code)) : resolve());
      });
    } else {
      const { startArchiveServerAsync } = await import('./dist/server/index.mjs');
      const app = await startArchiveServerAsync({ port: 0, serveStatic: false, writeRuntimeFile: false,
        dataDir: process.env.ARCHIVE_DATA_DIR, userHome: process.env.HOME });
      try {
        const get = async (api, options) => (await fetch(app.url + api, options)).json();
        const list = await get('/api/sources/aistudio/conversations');
        assert.equal(list.items?.length, 1, JSON.stringify(list));
        const hits = await get('/api/sources/aistudio/search?q=needle');
        assert.equal(hits.hits.length, 1);
        const result = await get('/api/exporters/export-markdown/run', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: 'aistudio', conversationId: list.items[0].id }),
        });
        assert.match(result.content, /Hello needle/);
        console.log('export OK ' + (process.versions.electron ?? process.versions.node));
      } finally { await app.shutdown(); }
    }
  `);
  const runtimes = [process.execPath];
  const electronPath = path.resolve("node_modules/electron/path.txt");
  if (fs.existsSync(electronPath)) {
    runtimes.push(path.resolve("node_modules/electron/dist", fs.readFileSync(electronPath, "utf8").trim()));
  }
  for (const runtime of runtimes) {
    const result = execFileSync(runtime, [entry], { cwd: dataDir, windowsHide: true, encoding: "utf8", timeout: 20000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", HOME: dataDir, USERPROFILE: dataDir, ARCHIVE_DATA_DIR: dataDir,
        AISTUDIO_ARCHIVE_DIR: root, CODEX_HOME: path.join(dataDir, "codex"), CLAUDE_HOME: path.join(dataDir, "claude"),
        AGY_DIR: path.join(dataDir, "antigravity") } });
    assert.match(result, /export OK/);
    t.diagnostic(result.trim().split("\n").at(-1)!);
  }
});
