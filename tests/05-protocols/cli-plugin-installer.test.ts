import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { SourceConfigStore } from "../../server/source-config";
import { ChatRoamerCore } from "../../server/services/headless-app";
import { githubBase, PluginInstaller } from "../../core/plugin-installer";
import { DEFAULT_PLUGIN_ICON } from "../../core/plugin-manifest";
import { createArchiveHttpServerWithContext } from "../../server/index";
import { McpConfigStore } from "../../server/services/mcp-config";
import type { PluginPackageSummary, PluginUpdateResponse, SourcePluginSummary } from "../../shared/types";

const sourceId = "test-source";
const exporterId = "test-text";
const caps = {
  supportsCollaboration: true,
  hookBridge: { promptEvent: "user_prompt_submit" as const, responseEnvelope: "hook_context" as const },
  wakeableChannels: ["cli"],
  supportsDeepLink: true,
  deepLinkPrefixes: ["demo://thread/"],
};
function manifest(id = sourceId, exporter = false) {
  return {
    schemaVersion: 1, id, name: id, title: `Title ${id}`, description: "Fixture", version: "1.0.0",
    icon: "icon.svg", main: "main.js", defaultEnabled: true,
    ...(exporter ? {
      kind: "exporter", permissions: [], exporterSpec: { formatId: "plain", label: "Plain", fileExtension: ".txt", mimeType: "text/plain" },
    } : {
      kind: "source", permissions: ["read_sessions", "spawn_cli", "edit_client_config"],
      sourceCapabilities: caps, defaultDirHint: "~/untrusted", rootEnv: ["HOME"],
    }),
  };
}
const code = `
const summary = { id: "t1", title: "Demo", updatedAt: "2026-01-02", preview: "hello",
  stats: { turnCount: 2, totalTokens: 20, thoughtTokens: 0, groundingCount: 0 } };
exports.scanSummaries = () => [{ summary, stamp: "1" }];
exports.readDetail = async (ctx, id) => id !== "t1" ? null : ({ ...summary, messages: [
  { id: "m1", role: "user", turnNumber: 1, text: ctx.fs ? await ctx.fs.readText("input.txt") : "empty" },
  { id: "m2", role: "model", turnNumber: 2, text: "needle", thought: {text: "extra"} }
] });
exports.buildWakePlan = () => "wake";
exports.planHooks = () => "hooks";
`;
const exporterCode = `exports.exportConversation = (_, detail) => ({content: "Text:" + detail.messages[0].text,
  suggestedFilename: "out.txt", mimeType: "text/plain"})`;

function setup(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-m3-"));
  const dataDir = path.join(tmp, "data");
  const archive = path.join(tmp, "archive");
  fs.mkdirSync(archive);
  fs.writeFileSync(path.join(archive, "input.txt"), "本地文本");
  const env = { HOME: tmp, USERPROFILE: tmp, ARCHIVE_DATA_DIR: dataDir };
  const apps: ChatRoamerCore[] = [];
  const start = () => {
    const app = new ChatRoamerCore({ dataDir, env });
    apps.push(app);
    return app;
  };
  t.after(async () => {
    await Promise.all(apps.map(a => a.dispose()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const make = (id = sourceId, exporter = false) => {
    const dev = fs.mkdtempSync(path.join(tmp, "my-plugin-dev-"));
    fs.writeFileSync(path.join(dev, "manifest.json"), JSON.stringify(manifest(id, exporter)));
    fs.writeFileSync(path.join(dev, "main.js"), exporter ? exporterCode : code);
    fs.writeFileSync(path.join(dev, "icon.svg"), DEFAULT_PLUGIN_ICON);
    return dev;
  };
  const read = (file: string) => JSON.parse(fs.readFileSync(path.join(dataDir, file), "utf8"));
  return { tmp, dataDir, archive, env, start, make, read };
}

for (const mode of ["copy", "link"] as const) {
  test(`M3 ${mode} 双类型安装、最小来源契约、热重载、双向同步和安全卸载`, async t => {
    const { start, archive, make, read, dataDir } = setup(t);
    const app = start();
    const src = make(), exp = make(exporterId, true);
    fs.writeFileSync(path.join(src, "README.md"), "docs");
    fs.writeFileSync(path.join(src, "LICENSE"), "license");
    fs.writeFileSync(path.join(src, "postinstall.js"), "throw Error()");
    assert.equal(app.installer.installLocal(src, mode), sourceId);
    app.installer.installLocal(exp, mode);
    const pkg = (id: string) => app.registry.listPackages().plugins.find(p => p.id === id)!;
    assert.equal(pkg(sourceId).installMode, mode);
    assert.equal(pkg(sourceId).rootDir, "");
    assert.deepEqual(pkg(sourceId).grantedPermissions, ["read_sessions"]);
    assert.deepEqual(pkg(sourceId).sourceCapabilities?.wakeableChannels, []);
    const dest = path.join(dataDir, "plugins", sourceId);
    if (mode === "copy") assert.deepEqual(fs.readdirSync(dest).sort(), ["LICENSE", "README.md", "icon.svg", "main.js", "manifest.json"]);
    else {
      assert.equal(pkg(sourceId).localDir, src);
      assert.equal(fs.existsSync(dest), false);
    }
    await app.registry.updateSource(sourceId, { rootDir: archive });
    const instance = app.registry.getEnabledInstance(sourceId)!;
    assert.equal((await instance.listConversations()).totals.turns, 2);
    assert.equal((await instance.searchConversations("needle"))[0].source, sourceId);
    const detail = (await instance.getConversation("t1"))!;
    assert.equal(detail.messages[0].text, "本地文本");
    assert.equal((await app.host.exportConversation(exporterId, detail)).content, "Text:本地文本");
    const active = mode === "link" ? src : dest;
    const activeExporter = mode === "link" ? exp : path.join(dataDir, "plugins", exporterId);
    fs.writeFileSync(path.join(active, "main.js"), code.replace("Demo", "Changed"));
    fs.writeFileSync(path.join(active, "manifest.json"), JSON.stringify({ ...manifest(), version: "2.0.0", sourceCapabilities: { ...caps, supportsToolCalls: true } }));
    fs.writeFileSync(path.join(active, "icon.svg"), DEFAULT_PLUGIN_ICON.replace("#657588", "#ffffff"));
    assert.equal((await instance.getConversation("t1"))!.title, "Demo");
    app.host.reloadPlugin(sourceId);
    assert.equal(pkg(sourceId).version, "2.0.0");
    assert.equal(pkg(sourceId).sourceCapabilities?.supportsToolCalls, true);
    assert.match(app.host.getIcon(sourceId)!, /ffffff/);
    assert.notEqual(app.registry.getEnabledInstance(sourceId), instance);
    assert.equal((await app.registry.getEnabledInstance(sourceId)!.getConversation("t1"))!.title, "Changed");
    fs.writeFileSync(path.join(activeExporter, "main.js"), exporterCode.replace("Text:", "New:"));
    app.host.reloadPlugin(exporterId);
    assert.equal((await app.host.exportConversation(exporterId, detail)).content, "New:本地文本");
    const restarted = start();
    assert.equal(restarted.registry.getEnabledInstance(sourceId)?.getRootDir(), archive);
    restarted.installer.removePlugin(sourceId);
    restarted.installer.removePlugin(exporterId);
    assert.equal(app.registry.getPluginMeta(sourceId), undefined);
    assert.equal(pkg(exporterId), undefined);
    assert.equal(read("sources.json").sources[sourceId], undefined);
    assert.equal(read("plugins-registry.json").plugins[sourceId], undefined);
    assert.equal(fs.existsSync(dest), false);
    assert.equal(fs.existsSync(path.join(dataDir, "plugins", exporterId)), false);
    assert.ok(fs.existsSync(path.join(src, "main.js")) && fs.existsSync(path.join(exp, "main.js")));
  });
}

test("M3 权限持久化、跨实例撤销、禁用内置插件与重新安装清空高权限", async t => {
  const { start, make, archive, read } = setup(t);
  const app = start();
  const dev = make();
  app.installer.installLocal(dev);
  await assert.rejects(app.host.invoke(sourceId, "buildWakePlan"), /未授权/);
  await assert.rejects(app.host.invoke(sourceId, "planHooks"), /未授权/);
  app.registry.updatePackage(sourceId, { rootDir: archive, grantedPermissions: { spawn_cli: true, edit_client_config: true } });
  app.host.setEnabled("export-markdown", false);
  app.host.setPermission("codex", "spawn_cli", false);
  const restarted = start();
  assert.equal(restarted.host.hasPermission("codex", "spawn_cli"), false);
  assert.equal(restarted.host.isEnabled("export-markdown"), false);
  assert.equal(await restarted.host.invoke(sourceId, "buildWakePlan"), "wake");
  assert.equal(await restarted.host.invoke(sourceId, "planHooks"), "hooks");
  assert.deepEqual(restarted.registry.capabilities(sourceId).wakeableChannels, ["cli"]);
  app.registry.updatePackage(sourceId, { grantedPermissions: ["read_sessions"] });
  assert.equal(restarted.host.hasPermission(sourceId, "edit_client_config"), false);
  await assert.rejects(restarted.host.invoke(sourceId, "planHooks"), /未授权/);
  assert.equal(restarted.registry.capabilities(sourceId).hookBridge, undefined);
  restarted.host.setPermission(sourceId, "read_sessions", false);
  assert.equal(app.registry.getEnabledInstance(sourceId), null);
  await assert.rejects(app.host.invoke(sourceId, "readDetail", "t1"), /未授权/);
  await app.registry.updateSource(sourceId, { enabled: false });
  assert.equal(start().host.isEnabled(sourceId), false);
  assert.equal(read("plugins-registry.json").plugins[sourceId].enabled, false);
  assert.equal(read("sources.json").sources[sourceId].enabled, false);
  app.registry.updatePackage(sourceId, { enabled: true, grantedPermissions: { spawn_cli: true } });
  app.installer.installLocal(dev);
  assert.equal(app.host.hasPermission(sourceId, "spawn_cli"), false);
  assert.equal(app.host.sourceRoot(sourceId), "");
});

test("M3 拒绝覆盖内置 ID、非普通文件和超限包，支持合法目录联接与硬链接文件且失败保留旧版本", t => {
  const { start, tmp, make } = setup(t);
  const { host, installer } = start();
  for (const p of host.listPlugins()) {
    const dir = make(p.id);
    assert.throws(() => installer.installLocal(dir), /内置/);
    assert.throws(() => installer.installLocal(dir, "link"), /内置/);
    assert.equal(installer.removePlugin(p.id), p.id);
    assert.equal(host.manifest(p.id), undefined);
  }
  assert.throws(() => installer.removePlugin("../bad"));
  const linkedDev = make("junction-plugin");
  const junction = path.join(tmp, "junction");
  fs.symlinkSync(linkedDev, junction, process.platform === "win32" ? "junction" : "dir");
  assert.equal(installer.installLocal(junction, "link"), "junction-plugin");
  const hardlinkedDev = make("hardlink-plugin");
  const readmeAlias = path.join(tmp, "README.alias.md");
  fs.writeFileSync(readmeAlias, "hardlinked-doc");
  fs.linkSync(readmeAlias, path.join(hardlinkedDev, "README.md"));
  assert.equal(installer.installLocal(hardlinkedDev, "copy"), "hardlink-plugin");
  const dev = make();
  installer.installLocal(dev);
  fs.symlinkSync(dev, path.join(dev, "LICENSE"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => installer.installLocal(dev), /LICENSE/);
  for (const [name, max] of Object.entries({ "manifest.json": 64, "main.js": 2048, "icon.svg": 128, "README.md": 128, LICENSE: 128 })) {
    const dir = make();
    fs.writeFileSync(path.join(dir, name), Buffer.alloc(max * 1024 + 1));
    assert.throws(() => installer.installLocal(dir), /限制/);
  }
  assert.equal(host.manifest(sourceId)?.version, "1.0.0");
});

test("M3 开发包启动时损坏，修复后可重载并恢复原配置，变更 ID 会被拒绝", async t => {
  const { start, make, archive } = setup(t);
  const dev = make();
  const app = start();
  app.installer.installLocal(dev, "link");
  app.registry.updatePackage(sourceId, { rootDir: archive });
  const file = path.join(dev, "manifest.json");
  fs.writeFileSync(file, "{}");
  const second = start();
  assert.equal(second.registry.getPluginMeta(sourceId), undefined);
  assert.equal(second.host.listErrors()[0].id, sourceId);
  fs.writeFileSync(file, JSON.stringify(manifest("other-id")));
  assert.throws(() => second.host.reloadPlugin(sourceId), /ID/);
  fs.writeFileSync(file, JSON.stringify(manifest()));
  second.host.reloadPlugin(sourceId);
  assert.equal(second.host.listErrors().length, 0);
  assert.equal((await second.detail("t1", sourceId)).messages[0].text, "本地文本");
});

test("M3 来源配置写入失败时回滚已替换的目录和授权记录", t => {
  const { start, make, archive, dataDir, read } = setup(t);
  const app = start();
  const dev = make();
  app.installer.installLocal(dev);
  app.registry.updatePackage(sourceId, { rootDir: archive, grantedPermissions: { edit_client_config: true } });
  fs.writeFileSync(path.join(dev, "manifest.json"), JSON.stringify({ ...manifest(), version: "2.0.0" }));
  const before = read("plugins-registry.json");
  const failure = t.mock.method(SourceConfigStore.prototype, "replaceEntry", () => { throw new Error("IO failure"); });
  assert.throws(() => app.installer.installLocal(dev), /IO failure/);
  failure.mock.restore();
  assert.deepEqual(read("plugins-registry.json"), before);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "plugins")), [sourceId]);
  const restarted = start();
  assert.equal(restarted.host.manifest(sourceId)?.version, "1.0.0");
  assert.equal(restarted.host.hasPermission(sourceId, "edit_client_config"), true);
  assert.equal(restarted.host.sourceRoot(sourceId), archive);
});

async function listen(t: TestContext, server: http.Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  return `http://127.0.0.1:${addr.port}`;
}

async function githubMock(t: TestContext) {
  const seen: string[] = [];
  const base = await listen(t, http.createServer((req, res) => {
    const url = req.url!;
    seen.push(url);
    if (url.includes("/slow/")) return;
    if (url.includes("/redirect/")) return res.writeHead(302, { Location: "/no" }).end();
    if (url.endsWith("/manifest.json")) {
      if (url.includes("/invalid/")) return res.end(JSON.stringify({ ...manifest(), main: "other.js" }));
      return res.end(JSON.stringify(manifest(url.includes("/builtin/") ? "aistudio" : "remote")));
    }
    if (url.endsWith("/main.js")) {
      if (url.includes("/large/")) {
        // 不给 Content-Length，也不结束响应，要求客户端在到达上限时主动中断。
        for (let i = 0; i < 33; i++) res.write(Buffer.alloc(65536));
        return;
      }
      return res.end(code);
    }
    if (url.endsWith("/icon.svg")) return res.end(url.includes("/unsafe/") ? '<svg onload="x()"/>' : DEFAULT_PLUGIN_ICON);
    res.writeHead(404).end();
  }));
  const fetchImpl: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://raw.githubusercontent.com");
    assert.equal(options?.redirect, "error");
    return fetch(base + url.pathname, options);
  };
  return { fetchImpl, seen };
}

test("M3 GitHub 只下载三个静态文件，拦截非法 URL、重定向、超时、流式超限、恶意 SVG 和非法清单", async t => {
  const { start, dataDir, read } = setup(t);
  const { host } = start();
  const { fetchImpl, seen } = await githubMock(t);
  const installer = new PluginInstaller(host, { fetchImpl, timeoutMs: 3000 });
  const base = "https://raw.githubusercontent.com/team/repo";
  assert.equal(githubBase("team/repo"), `${base}/HEAD`);
  assert.equal(githubBase("https://github.com/team/repo"), `${base}/HEAD`);
  assert.equal(githubBase("https://github.com/team/repo/tree/main/p"), `${base}/main/p`);
  assert.equal(githubBase(`${base}/main/p/manifest.json`), `${base}/main/p`);
  for (const raw of ["http://github.com/team/repo", "https://localhost/team/repo", "https://github.com.evil.test/team/repo",
    "https://github.com@127.0.0.1/team/repo", "file:///C:/tmp", `${base}/main/../x`, `${base}/main/%2e%2e`, "a/b@../x"]) {
    await assert.rejects(installer.installFromGithub(raw));
  }
  assert.deepEqual(seen, []);
  const id = await installer.installFromGithub("team/repo@v1.0.0");
  assert.deepEqual(seen, ["manifest.json", "main.js", "icon.svg"].map(f => `/team/repo/v1.0.0/${f}`));
  assert.deepEqual(read("plugins-registry.json").plugins[id].grantedPermissions, ["read_sessions"]);
  assert.equal(host.installation(id)?.installMode, "github");
  assert.equal(host.installation(id)?.sourceSpec, "team/repo@v1.0.0");
  await assert.rejects(installer.installFromGithub("team/repo@large"), /main.js.*限制/);
  await assert.rejects(installer.installFromGithub("team/repo@unsafe"), /icon.svg/);
  await assert.rejects(installer.installFromGithub("team/repo@invalid"), /main/);
  await assert.rejects(installer.installFromGithub("team/repo@builtin"), /内置/);
  await assert.rejects(installer.installFromGithub("team/repo@redirect"));
  await assert.rejects(installer.installFromGithub("team/repo@slow", { timeoutMs: 75 }), /超时/);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "plugins")), [id]);
  host.setPermission(id, "spawn_cli", true);
  await installer.installFromGithub("https://github.com/team/repo/tree/release/sub");
  assert.equal(host.hasPermission(id, "spawn_cli"), false);
  assert.equal(seen.at(-1), "/team/repo/release/sub/icon.svg");
  installer.removePlugin(id);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "plugins")), []);
});

test("M3 HTTP 管理所有路由，同源校验、权限门控、数据源双向配置、MCP 工具通知", async t => {
  const { start, tmp, dataDir, archive, make } = setup(t);
  const { registry, host } = start();
  const { server, mcpGateway } = createArchiveHttpServerWithContext({
    registry, userHome: tmp, dataDir, serveStatic: false, githubOptions: await githubMock(t),
    mcpConfigStore: new McpConfigStore(dataDir),
  });
  const notify = t.mock.method(mcpGateway, "notifyToolsChanged");
  const base = await listen(t, server);
  const api = async (method: string, route: string, data?: unknown, status = 200, origin = base, type = "application/json") => {
    const res = await fetch(base + "/api/" + route, { method, headers: { ...(origin ? { Origin: origin } : {}), "Content-Type": type },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    const response = await res.json() as PluginUpdateResponse & { removedId?: string; error?: string };
    assert.equal(res.status, status, `${route} ${JSON.stringify(response.error)}`);
    return response;
  };
  const dirPath = make();
  const route = `plugins/${sourceId}`;
  for (const [method, url] of [["POST", "plugins/install/local"], ["POST", "plugins/install/github"], ["PATCH", route],
    ["POST", route + "/reload"], ["DELETE", route], ["PATCH", `sources/${sourceId}`]]) {
    await api(method, url, {}, 403, base.replace("127.0.0.1", "localhost"));
  }
  await api("POST", "plugins/install/local", { dirPath }, 403, "");
  await api("POST", "plugins/install/local", { dirPath }, 415, base, "text/plain");
  await api("POST", "plugins/install/local", { dirPath, mode: "github" }, 400);
  await api("DELETE", "plugins/unknown-entry", undefined, 400);
  assert.equal(notify.mock.callCount(), 0);
  const added = await api("POST", "plugins/install/local", { dirPath, mode: "link" });
  assert.equal(added.plugin.localDir, dirPath);
  assert.equal(added.plugin.installMode, "link");
  assert.deepEqual(added.plugin.sourceCapabilities?.wakeableChannels, []);
  assert.ok(added.sources.some((p: SourcePluginSummary) => p.id === sourceId));
  assert.equal(notify.mock.callCount(), 1);
  assert.match(await (await fetch(base + added.plugin.iconUrl)).text(), /<svg/);
  await api("PATCH", route, { grantedPermissions: { unknown: true } }, 400);
  await api("PATCH", route, { enabled: "false" }, 400);
  await api("PATCH", route, { rootDir: archive, grantedPermissions: { spawn_cli: true, edit_client_config: true } });
  assert.equal(await host.invoke(sourceId, "planHooks"), "hooks");
  const getSource = async () => (await api("GET", "sources")).sources.find((p: SourcePluginSummary) => p.id === sourceId);
  const getPackage = async () => (await api("GET", "plugins")).plugins.find((p: PluginPackageSummary) => p.id === sourceId);
  assert.equal((await getSource())!.rootDir, archive);
  assert.deepEqual((await getSource())!.capabilities.wakeableChannels, ["cli"]);
  assert.deepEqual((await getPackage())!.sourceCapabilities?.hookBridge, caps.hookBridge);
  await api("PATCH", `sources/${sourceId}`, { enabled: false, rootDir: tmp });
  assert.equal((await getPackage())!.enabled, false);
  assert.equal((await getPackage())!.rootDir, tmp);
  await api("PATCH", route, { enabled: true, grantedPermissions: ["read_sessions"] });
  assert.equal((await getSource())!.enabled, true);
  assert.equal((await getSource())!.capabilities.hookBridge, undefined);
  await assert.rejects(host.invoke(sourceId, "planHooks"), /未授权/);
  fs.writeFileSync(path.join(dirPath, "main.js"), code.replace("Demo", "Reloaded"));
  await api("POST", route + "/reload");
  assert.equal((await registry.getEnabledInstance(sourceId)!.listConversations()).items[0].title, "Reloaded");
  const gh = await api("POST", "plugins/install/github", { repoOrUrl: "test/fixture" });
  assert.equal(gh.plugin.installMode, "github");
  assert.deepEqual(gh.plugin.grantedPermissions, ["read_sessions"]);
  await api("DELETE", "plugins/remote");
  assert.equal((await api("DELETE", route)).removedId, sourceId);
  assert.equal(await getSource(), undefined);
  assert.equal(await getPackage(), undefined);
  assert.equal(notify.mock.callCount(), 8);
  assert.ok(fs.existsSync(dirPath));
  // 模拟独立 CLI 操作。此处不通过读取 API 触发惰性刷新。
  const other = start();
  other.installer.installLocal(dirPath, "link");
  const deadline = Date.now() + 5000;
  while (notify.mock.callCount() === 8 && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
  assert.equal(notify.mock.callCount(), 9);
  assert.equal((await getSource())!.id, sourceId);
  const removed = await api("DELETE", "plugins/export-markdown");
  assert.equal(removed.removedId, "export-markdown");
  assert.ok(!removed.plugins.some(p => p.id === "export-markdown"));
  assert.equal(other.host.manifest("export-markdown"), undefined);
});


test("M3 实际 roamer 子进程支持七组命令、开发链接、授权、纯正文管道和正常退出", async t => {
  const { tmp, dataDir, env, make, archive, start } = setup(t);
  const entry = path.resolve("dist/cli/roamer.mjs");
  const app = start();
  const dev = make(), exporter = make(exporterId, true);
  const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env, ARCHIVE_DATA_DIR: path.join(tmp, "other") };
  for (const plugin of app.host.listPlugins()) for (const key of plugin.rootEnv ?? []) childEnv[key] = path.join(tmp, key);
  const stub = path.join(tmp, "offline.mjs");
  const files = { "manifest.json": JSON.stringify(manifest("cli-github")), "main.js": code, "icon.svg": DEFAULT_PLUGIN_ICON };
  fs.writeFileSync(stub, `globalThis.fetch = async input => {
    if (!String(input).startsWith("https://raw.githubusercontent.com/team/repo/main/")) throw Error("offline");
    return new Response(${JSON.stringify(files)}[String(input).split("/").at(-1)]);
  };`);
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, ["--import", pathToFileURL(stub).href, entry, "--data-dir", dataDir, ...args], {
      cwd: tmp, env: childEnv, encoding: "utf8", timeout: 10_000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${args.join(" ")} ${result.stderr}`);
    return result.stdout;
  }
  const json = (...args: string[]) => JSON.parse(run(...args, "--json"));
  const plugins = (...args: string[]) => json("plugins", ...args);
  assert.match(run("--help"), /plugins/);
  assert.equal(plugins("install", "--github", "team/repo@main").plugin.installMode, "github");
  plugins("remove", "cli-github");
  assert.equal(plugins("install", dev, "--link").plugin.localDir, dev);
  assert.equal(plugins("install", exporter).plugin.installMode, "copy");
  assert.equal(plugins("root", sourceId, archive).plugin.rootDir, archive);
  assert.ok(plugins("list").plugins.some((p: PluginPackageSummary) => p.id === sourceId));
  assert.equal(plugins("disable", sourceId).plugin.enabled, false);
  assert.equal(app.registry.getEnabledInstance(sourceId), null);
  assert.equal(plugins("enable", sourceId).plugin.enabled, true);
  assert.ok(plugins("grant", sourceId, "spawn_cli").plugin.grantedPermissions.includes("spawn_cli"));
  assert.equal(await app.host.invoke(sourceId, "buildWakePlan"), "wake");
  assert.deepEqual(plugins("revoke", sourceId, "spawn_cli").plugin.grantedPermissions, ["read_sessions"]);
  await assert.rejects(app.host.invoke(sourceId, "buildWakePlan"), /未授权/);
  assert.ok(json("sources").sources.find((s: SourcePluginSummary) => s.id === sourceId).dirExists);
  const src = ["--source", sourceId];
  assert.equal(json("ls", ...src, "--query", "Demo", "--archived", "--limit", "1").conversations[0].id, "t1");
  const recent = json("read", "t1", ...src, "--turns", "1");
  assert.deepEqual(recent.returnedTurnNumbers, [2]);
  assert.equal(recent.messages[0].thought, undefined);
  const uri = "demo://thread/t1";
  assert.equal(json("read", uri, "--turns", "1-2", "--include-thoughts").messages[1].thought, "extra");
  assert.equal(json("search", "needle", ...src, "--limit", "20").hits[0].matches[0].snippet, "needle");
  const content = run("export", "t1", ...src, "--format", "plain");
  assert.equal(content, "Text:本地文本");
  const out = path.join(tmp, "export.txt");
  assert.equal(run("export", uri, "--format", exporterId, "--out", out), "");
  assert.equal(fs.readFileSync(out, "utf8"), content);
  assert.equal(json("send", "--target", `${sourceId}:t1`, "--message", "hello", "--mode", "next").deliveryMode, "next_prompt");
  assert.equal(json("send", "--target", uri, "--message", "hello2", "--mode", "auto").status, "queued");
  assert.equal((await app.mailbox.list()).length, 2);
  // 仅在受控测试插件上运行 node --version，验证 now 等待监管结束再退出。
  const runner = make("test-runner");
  fs.writeFileSync(path.join(runner, "manifest.json"), JSON.stringify({ ...manifest("test-runner"),
    cli: { commandKey: "node" }, sourceCapabilities: { supportsCollaboration: true, wakeableChannels: ["desktop", "cli"] } }));
  fs.writeFileSync(path.join(runner, "main.js"), code.replace('() => "wake"', '() => ({commandKey:"node",args:["--version"]})'));
  plugins("install", runner);
  plugins("grant", "test-runner", "spawn_cli");
  assert.equal(json("send", "--target", "test-runner:t1", "--message", "hello3", "--mode", "now").status, "delivered");
  plugins("remove", "test-runner");
  fs.writeFileSync(path.join(dev, "main.js"), code.replace("Demo", "V2"));
  plugins("reload", sourceId);
  assert.equal((await app.detail(uri)).title, "V2");
  assert.equal(plugins("remove", sourceId).removedId, sourceId);
  assert.equal(plugins("remove", exporterId).removedId, exporterId);
  assert.ok(fs.existsSync(path.join(dev, "main.js")));
  assert.equal(app.registry.getPluginMeta(sourceId), undefined);
  assert.equal(plugins("remove", "export-markdown").removedId, "export-markdown");
  assert.equal(app.host.listExporters().length, 0);
  assert.ok(!plugins("list").plugins.some((p: PluginPackageSummary) => p.id === "export-markdown"));
  assert.equal(fs.existsSync(childEnv.ARCHIVE_DATA_DIR!), false);
});
