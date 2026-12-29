import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { CliSupervisor, formatCliExitError } from "../../core/cli-supervisor";
import { McpGateway } from "../../server/mcp/gateway";
import { McpConfigStore } from "../../server/services/mcp-config";
import { CollabTaskService } from "../../server/services/collab-task-service";
import { inspectClientConnections } from "../../server/services/hook-config";
import { PluginHost } from "../../core/plugin-host";
import { PluginInstaller } from "../../core/plugin-installer";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { SourceConfigStore } from "../../server/source-config";
import { buildEffectiveMcpTools } from "../../server/services/archive-query-service";

function fixture(t: TestContext) {
  const parent = fs.realpathSync(os.tmpdir());
  const tmp = fs.mkdtempSync(path.join(parent, "roamer-plugin-life-"));
  const archive = path.join(tmp, "archive");
  fs.mkdirSync(archive);
  const input = path.join(archive, "sample.json");
  fs.writeFileSync(input, JSON.stringify({ chunkedPrompt: { chunks: [
    { role: "user", text: "只读样本" }, { role: "model", text: "独立插件回答" },
  ] } }));
  const hosts: PluginHost[] = [];
  t.after(() => {
    for (const host of hosts) host.dispose();
    assert.equal(fs.realpathSync(tmp), tmp);
    assert.equal(path.dirname(tmp), parent);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 });
    assert.ok(!fs.existsSync(tmp));
  });
  const pkg = (id: string) => path.resolve("dist/plugins", id);
  function profile(name: string, ...ids: string[]) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    for (const id of ids) fs.cpSync(pkg(id), path.join(dir, id), { recursive: true });
    return dir;
  }
  function open(builtinDir: string, user = "data") {
    const dataDir = path.join(tmp, user);
    const host = new PluginHost({ dataDir, builtinDir });
    hosts.push(host);
    const registry = new SourcePluginRegistry([], { dataDir, pluginHost: host,
      env: { HOME: tmp, USERPROFILE: tmp, ARCHIVE_DATA_DIR: dataDir, CODEX_HOME: archive, AISTUDIO_ARCHIVE_DIR: archive } });
    return { host, registry, installer: new PluginInstaller(host), ids: () => host.listPlugins().map(p => p.id).sort() };
  }
  return { tmp, pkg, archive, input, profile, open };
}

test("同一发行目录、两个用户：卸载不是停用，重启、升级、跨宿主刷新都不补装", t => {
  const { profile, open, archive } = fixture(t);
  const first = profile("v1", "codex", "export-markdown");
  const next = profile("v2", "codex", "export-markdown", "claude");
  const app = open(first), cli = open(first), second = open(first, "other");
  assert.deepEqual(app.ids(), ["codex", "export-markdown"]);
  assert.equal(app.host.sourceRoot("codex"), archive);
  assert.ok(app.host.hasPermission("codex", "spawn_cli"));
  assert.ok(app.registry.getEnabledInstance("codex"));
  cli.installer.removePlugin("codex");
  assert.equal(app.registry.getEnabledInstance("codex"), null);
  assert.equal(app.registry.getPluginMeta("codex"), undefined);
  assert.deepEqual(app.registry.collaborationIds(), []);
  assert.deepEqual(buildEffectiveMcpTools(["roamer_ask"], ["codex"], app.registry.collaborationIds()), []);
  assert.throws(() => app.host.reloadPlugin("codex"), /未知插件/);
  assert.throws(() => app.installer.removePlugin("codex"), /未知插件/);
  app.installer.removePlugin("export-markdown");
  assert.deepEqual(cli.host.listExporters(), []);
  assert.deepEqual(open(first).ids(), []);
  assert.deepEqual(open(next).ids(), []);
  assert.deepEqual(second.ids(), ["codex", "export-markdown"]);
  assert.deepEqual(open(next, "new").ids(), ["claude", "codex", "export-markdown"]);
  assert.ok(fs.existsSync(path.join(first, "codex", "main.js")));
});

test("Bare 首启零包，独立装入真实数据源和导出插件、授权目录、阅读导出、卸载回零", async t => {
  const { profile, open, pkg, archive, input } = fixture(t);
  const bare = profile("bare");
  const app = open(bare);
  assert.deepEqual(app.ids(), []);
  assert.deepEqual(open(profile("more", "claude")).ids(), []);
  app.installer.installLocal(pkg("aistudio"));
  app.installer.installLocal(pkg("export-markdown"));
  assert.equal(app.host.sourceRoot("aistudio"), "");
  app.registry.updatePackage("aistudio", { rootDir: archive });
  const restarted = open(bare);
  const inst = restarted.registry.getEnabledInstance("aistudio")!;
  const items = (await inst.listConversations()).items;
  assert.equal(items.length, 1);
  const detail = await inst.getConversation(items[0].id);
  assert.ok(detail);
  assert.match((await restarted.host.exportConversation("export-markdown", detail)).content, /独立插件回答/);
  app.installer.removePlugin("aistudio");
  app.installer.removePlugin("export-markdown");
  assert.deepEqual(restarted.ids(), []);
  assert.deepEqual(open(bare).ids(), []);
  assert.ok(fs.existsSync(input));
});

test("卸载预装只撤销登记，不删除同名目录、不激活影子包；显式重装不继承根或高权限", t => {
  const { tmp, profile, open, pkg, archive } = fixture(t);
  const dist = profile("dist", "codex");
  const app = open(dist);
  app.registry.updatePackage("codex", { rootDir: archive });
  const shadow = path.join(tmp, "data/plugins/codex");
  fs.cpSync(pkg("codex"), shadow, { recursive: true });
  app.installer.removePlugin("codex");
  assert.ok(fs.existsSync(path.join(shadow, "main.js")));
  assert.deepEqual(open(dist).ids(), []);
  assert.deepEqual(open(profile("empty")).ids(), []);
  const separate = open(dist, "separate");
  separate.installer.removePlugin("codex");
  separate.installer.installLocal(pkg("codex"));
  for (const { host, registry } of [separate, open(dist, "separate")]) {
    assert.equal(host.isBuiltin("codex"), false);
    assert.equal(host.sourceRoot("codex"), "");
    assert.equal(host.hasPermission("codex", "spawn_cli"), false);
    assert.equal(host.hasPermission("codex", "edit_client_config"), false);
    assert.equal(registry.canWake("codex", "cli"), false);
    assert.equal(registry.listPlugins()[0].rootDir, "");
  }
});

test("迁移旧登记不重置禁用和撤权，丢失的预装代码不由同名副本接管；事务失败可回滚", t => {
  const { tmp, profile, open, pkg } = fixture(t);
  const dist = profile("dist", "codex", "export-markdown");
  const data = path.join(tmp, "data");
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, "plugins-registry.json"), JSON.stringify({ version: 1,
    plugins: { codex: { installMode: "builtin", enabled: false, grantedPermissions: ["read_sessions"] } } }));
  const app = open(dist);
  assert.equal(app.host.isEnabled("codex"), false);
  assert.deepEqual(app.host.installation("codex")?.grantedPermissions, ["read_sessions"]);
  assert.ok(app.host.manifest("export-markdown"));
  const fail = t.mock.method(SourceConfigStore.prototype, "replaceEntry", () => { throw Error("IO failure"); });
  assert.throws(() => app.installer.removePlugin("codex"), /IO failure/);
  fail.mock.restore();
  assert.ok(app.registry.getPluginMeta("codex"));
  assert.equal(open(dist).host.isEnabled("codex"), false);
  fs.cpSync(pkg("codex"), path.join(data, "plugins/codex"), { recursive: true });
  const missing = open(profile("empty"));
  assert.deepEqual(missing.ids(), []);
  assert.equal(missing.host.hasPermission("codex", "spawn_cli"), false);
});

test("并行运行的服务只使用各自的信箱和插件：卸载即时生效，调用方不能传入另一个宿主", async t => {
  const { profile, open, tmp } = fixture(t);
  const dist = profile("bundled", "codex");
  const left = open(dist, "left"), right = open(dist, "right");
  const used: PluginHost[] = [];
  const leftService = new CollabTaskService({ registry: left.registry,
    cli: new CliSupervisor(async (_, options) => { used.push(options.host); }) });
  const rightService = new CollabTaskService({ registry: right.registry });
  try {
    const request = { targetSource: "codex", targetConversationId: "local-1", content: "隔离样本" };
    const item = await leftService.mailbox.enqueue(request, "web");
    assert.equal((await rightService.mailbox.list()).length, 0, "两个数据目录不能共用默认信箱");
    assert.ok(fs.existsSync(path.join(left.registry.dataDir, "mailbox.json")));
    await leftService.executeCli(item);
    const foreignOptions = { cwd: tmp, host: right.host };
    await leftService.executeCli(item, foreignOptions);
    assert.equal(used.length, 2);
    for (const host of used) assert.ok(host === left.host, "执行宿主由当前注册表决定");
    left.installer.removePlugin("codex");
    await assert.rejects(leftService.mailbox.enqueue(request, "web"), /不支持的目标客户端/);
    assert.deepEqual(await inspectClientConnections(tmp, left.host), {});
    assert.equal((await leftService.mailbox.list()).length, 1, "卸载不删历史");
    assert.equal((await rightService.mailbox.enqueue(request, "web")).targetSource, "codex");
  } finally {
    await Promise.all([leftService.shutdown(), rightService.shutdown()]);
  }
});

test("CLI 报错只应用目标插件声明的映射，缺省时不得借用其他插件的提示", () => {
  const detail = "Error: already has an active writer";
  assert.equal(formatCliExitError(1, detail), `本地助手续跑失败（退出码 1）：${detail}`);
  assert.equal(formatCliExitError(1, detail, [{ contains: "active writer", message: "示例占用" }]),
    "本地助手续跑失败（退出码 1）：示例占用");
});

test("网关未显式传配置时也只能读本实例的开放范围；卸载即收回工具，另一实例不受影响", async t => {
  const { profile, open } = fixture(t);
  const dist = profile("bundled", "codex");
  const left = open(dist, "left"), right = open(dist, "right");
  const base = "http://127.0.0.1:0";
  await new McpConfigStore(left.registry.dataDir).updateConfig({
    enabled: true, allowInjection: true, exposedSources: ["codex"], enabledTools: ["roamer_ask"],
  });
  const a = new McpGateway({ registry: left.registry });
  const b = new McpGateway({ registry: right.registry, stdioEnv: { ARCHIVE_DATA_DIR: left.registry.dataDir } });
  try {
    assert.deepEqual(a.getStatus(base).effectiveTools.map(tool => tool.name), ["roamer_ask"]);
    assert.equal(b.getStatus(base).config.enabled, false);
    assert.deepEqual(b.getStatus(base).effectiveSources, []);
    left.installer.removePlugin("codex");
    assert.deepEqual(a.getStatus(base).effectiveSources, []);
    assert.deepEqual(a.getStatus(base).effectiveTools, []);
    assert.deepEqual(b.getStatus(base).availableSources.map(p => p.id), ["codex"]);
    assert.equal(b.getStatus(base).stdioEnv?.ARCHIVE_DATA_DIR, right.registry.dataDir);
  } finally {
    await Promise.all([a.collabService.shutdown(), b.collabService.shutdown()]);
  }
});
