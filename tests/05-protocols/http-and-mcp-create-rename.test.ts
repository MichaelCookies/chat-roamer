import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import type { ServerResponse } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { CliQueryRequest } from "../../core/plugin-toolbox";
import { buildCliCreatePlan, buildCliLaunchArgs, resolveCliCommand } from "../../core/cli-supervisor";
import { ChatRoamerCore } from "../../server/services/headless-app";
import { normalizeMailLaunchFields } from "../../core/mail-address";
import { ModelCatalogStore } from "../../core/model-catalog";
import { PluginHost } from "../../core/plugin-host";
import { inferSelectionFromConversation, resolveLaunchModelParams, resolveModelDisplayBadges } from "../../shared/model-selection";
import { createArchiveHttpServerWithContext, type ArchiveHttpServerOptions } from "../../server/index";
import { ContextMailbox } from "../../server/services/context-mailbox";
import { McpConfigStore } from "../../server/services/mcp-config";
import { LocalMetaStore } from "../../server/meta-store";
import { McpGateway } from "../../server/mcp/gateway";
import { BUILTIN_SOURCE_PLUGINS } from "../../server/providers/builtin";
import { SourcePluginRegistry } from "../../server/providers/registry";
import type { ContextMail, ConversationDetail, PluginModelCatalog } from "../../shared/types";

function tempDir(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-backend-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function fixture(t: TestContext, stdout = "") {
  const dataDir = tempDir(t);
  const host = new PluginHost({ dataDir, cli: {
    probeAvailable: async () => ({ available: !!stdout }),
    queryCli: async () => ({ ok: true, stdout, stderr: "" }),
  } });
  t.after(() => host.dispose());
  return { dataDir, host, store: new ModelCatalogStore({ dataDir, host }) };
}

test("同一产物目录连续构建全量、单包、裸骨架，磁盘和加载结果均严格遵循 Profile", t => {
  const root = fs.mkdtempSync(path.resolve("dist", "test-profile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, "test.json");
  const out = path.join(root, "output");
  const plugins = path.join(out, "dist", "plugins");
  const all = fs.readdirSync("plugins").filter(name => fs.existsSync(path.join("plugins", name, "manifest.json"))).sort();
  assert.ok(all.length > 1);
  for (const selected of [all, ["antigravity"], []]) {
    fs.writeFileSync(config, JSON.stringify({ bundledPlugins: selected }));
    execFileSync(process.execPath, [path.resolve("scripts/tasks.mjs"), "build:plugins", "--no-prompt", "--config", config, "--out-dir", out], {
      windowsHide: true, env: { ...process.env, HOME: root, USERPROFILE: root },
    });
    assert.deepEqual(fs.readdirSync(plugins).sort(), selected);
    const host = new PluginHost({ builtinDir: plugins });
    try { assert.deepEqual(host.listPlugins().map(p => p.id).sort(), selected); }
    finally { host.dispose(); }
  }
});

test("Codex 缺少模型的会话从摘要、详情到续跑不虚构型号，真实型号仍保留", async t => {
  const { host, dataDir, store } = fixture(t);
  const id = "12345678-1111-4444-aaaa-111111111111";
  const root = path.join(dataDir, "archive");
  fs.mkdirSync(path.join(root, "sessions"), { recursive: true });
  const file = path.join(root, "sessions", `rollout-${id}.jsonl`);
  fs.writeFileSync(file, [
    { type: "session_meta", payload: { id, cwd: dataDir } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] } },
    { type: "event_msg", payload: { type: "task_complete" } },
  ].map(x => JSON.stringify(x)).join("\n") + "\n");
  host.setRootDir("codex", root);
  const entries = await host.invoke<{summary: {model: string}}[]>("codex", "scanSummaries", { refresh: true });
  assert.equal(entries[0].summary.model, "");
  const detail = await host.invoke<ConversationDetail>("codex", "readDetail", id);
  assert.equal(detail.model, "");
  const { catalog } = await store.getCatalog("codex");
  assert.ok(catalog.defaultModel);
  const selection = inferSelectionFromConversation(detail, catalog);
  const fields = resolveLaunchModelParams({ catalog, selectedModelId: selection.modelId, selectedPlanner: selection.planner,
    selectedEffort: selection.effort, selectedServiceTier: selection.serviceTier, allowCatalogDefault: false });
  const plan = await buildCliLaunchArgs("codex", id, "message", host, fields);
  assert.deepEqual(plan.args, ["exec", "resume", "--skip-git-repo-check", id, "-"]);
  fs.appendFileSync(file, JSON.stringify({ type: "turn_context", payload: { model: "gpt-6-sol" } }) + "\n");
  assert.equal((await host.invoke<ConversationDetail>("codex", "readDetail", id)).model, "gpt-6-sol");
});

test("Worker 目录外型号在冷、热缓存与重启后保持别名和强度，实时列表不混入历史型号", async t => {
  const { dataDir, host, store } = fixture(t);
  const id = "ac330837-3b28-47f6-8111-724a27e80cad";
  const root = path.join(dataDir, "archive");
  const logs = path.join(root, "brain", id, ".system_generated", "logs");
  fs.mkdirSync(logs, { recursive: true });
  fs.writeFileSync(path.join(logs, "transcript.jsonl"), [
    { type: "USER_INPUT", content: "hello" },
    { type: "PLANNER_RESPONSE", model: "gemini-helium-xhigh", content: "sample" },
  ].map(entry => JSON.stringify(entry)).join("\n"));
  host.setRootDir("antigravity", root);
  const detail = await host.invoke<ConversationDetail>("antigravity", "readDetail", id);
  assert.equal(detail.model, "gemini-helium-xhigh");
  const scannedModels = ["gemini-helium-high", "gemini-helium-xhigh", "gemini-4-test-low", "claude-opus-5-5", "MODEL_PLACEHOLDER_TEST"];
  for (const catalog of [
    (await store.getCatalog("antigravity", { scannedModels })).catalog,
    (await store.getCatalog("antigravity")).catalog,
    (await new ModelCatalogStore({ dataDir, host }).getCatalog("antigravity")).catalog,
  ]) {
    assert.equal(catalog.models.filter(m => m.id === "gemini-helium").length, 1);
    assert.equal(catalog.models.some(m => m.id === "gemini-helium-high" || m.id.startsWith("MODEL_PLACEHOLDER")), false);
    assert.equal(catalog.models.find(m => m.id === "gemini-4-test")?.shortName, "4 Test");
    assert.equal(catalog.models.some(m => m.id === "gemini-4-test-low"), false);
    assert.deepEqual(catalog.models.find(m => m.id === "gemini-4-test")?.supportedEfforts?.map(e => e.value), ["low"]);
    assert.deepEqual(resolveModelDisplayBadges({ catalog, rawModel: "gemini-helium-high", showRaw: false }),
      { modelLabel: "Gemini Helium", effortLabel: "高", tierLabel: "" });
    const selection = inferSelectionFromConversation(detail, catalog);
    assert.equal(selection.modelId, "gemini-helium");
    assert.equal(selection.effort, "xhigh");
    const plan = await buildCliCreatePlan("antigravity", { text: "test", targetModel: selection.modelId, targetEffort: selection.effort }, host);
    assert.deepEqual(plan.args.slice(0, 2), ["--model", "gemini-helium-xhigh"]);
  }
  await store.addCustomModel("antigravity", "gemini-lab-low");
  await store.addCustomModel("antigravity", "gemini-lab-high");
  const reloaded = await new ModelCatalogStore({ dataDir, host }).getCatalog("antigravity");
  const custom = reloaded.catalog.models.filter(m => m.id.startsWith("gemini-lab"));
  assert.deepEqual(custom.map(m => m.id), ["gemini-lab"]);
  assert.deepEqual(custom[0].supportedEfforts?.map(e => e.value), ["low", "high"]);
  const named = await store.addCustomModel("antigravity", "RawName");
  assert.equal(named.catalog.models.find(m => m.id === "RawName")?.name, "Raw Name");
  const live = fixture(t, "gemini-4-neon-high\nplain-model\ngemini-helium-high");
  const { catalog } = await live.store.getCatalog("antigravity", { scannedModels: ["unknown-old"] });
  assert.equal(catalog.sourceMethod, "cli_live");
  assert.deepEqual(catalog.models.map(m => m.id), ["gemini-4-neon", "plain-model", "gemini-helium"]);
  assert.deepEqual(catalog.models[1].supportedEfforts, []);
});

test("Claude 别名与 1M 规格在扫描、自定义、入队和插件发参中保真，其他字段仍禁止方括号", async t => {
  const { store, host, dataDir } = fixture(t);
  const id = "claude-opus-4-6[1m]";
  const { catalog } = await store.getCatalog("claude", { scannedModels: ["claude-opus-5-5", "claude-sonnet-4-5-20250929", "claude-sample-8-3"] });
  assert.equal(catalog.models.find(m => m.id === "claude-opus-5-5")?.shortName, "Opus 5.5");
  assert.equal(catalog.models.find(m => m.id === "claude-sample-8-3")?.name, "Claude Sample 8.3");
  assert.equal(catalog.models.find(m => m.id.endsWith("-20250929"))?.shortName, "Sonnet 4.5");
  const next = await store.addCustomModel("claude", id);
  assert.equal(next.catalog.models.find(m => m.id === id)?.shortName, "Opus 4.6 (1M)");
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "model-catalog.json"), "utf8"));
  assert.equal(saved.sources.claude.customModels[0].name, "Claude Opus 4.6 (1M)");
  const fields = normalizeMailLaunchFields({ targetModel: id });
  const create = await buildCliCreatePlan("claude", { text: "hello", ...fields }, host);
  const wake = await buildCliLaunchArgs("claude", "demo-id", "hello", host, fields);
  for (const { args } of [create, wake]) assert.equal(args[args.indexOf("--model") + 1], id);
  for (const targetModel of ["[1m]", "-x[1m]", "opus[2m]", "opus[1m]x", "opus[1m][1m]", "opus [1m]", "x".repeat(117) + "[1m]"]) {
    assert.throws(() => normalizeMailLaunchFields({ targetModel }), /非法字符/);
  }
  assert.throws(() => normalizeMailLaunchFields({ targetEffort: "high[1m]" }));
  assert.throws(() => normalizeMailLaunchFields({ targetServiceTier: "fast[1m]" }));
});

test("上版缓存中的旧自定义 ID 在插件升级后重新解析并持久化，不丢自定义显示名", async t => {
  const { dataDir, store } = fixture(t);
  const file = path.join(dataDir, "model-catalog.json");
  const raw = "gemini-helium-high";
  fs.writeFileSync(file, JSON.stringify({ version: 1, sources: { antigravity: {
    catalog: { source: "antigravity", sourceMethod: "builtin", models: [], updatedAt: new Date().toISOString() },
    customModels: [{ id: raw, name: raw }, { id: "user-model", name: "My Model" }], scannedModels: [],
  } } }));
  const { catalog } = await store.getCatalog("antigravity");
  assert.equal(catalog.models.find(m => m.id === "gemini-helium")?.name, "Gemini Helium");
  assert.equal(catalog.models.find(m => m.id === "user-model")?.name, "My Model");
  const saved = JSON.parse(fs.readFileSync(file, "utf8")).sources.antigravity.customModels;
  assert.equal(saved[0].id, "gemini-helium");
  assert.equal(saved[0].supportedEfforts[0].value, "high");
});

test("Codex 正式及目录外名称、AI Studio 导入标签通过实际单包解析", async t => {
  const { host, store, dataDir } = fixture(t);
  const { catalog } = await store.getCatalog("codex", { scannedModels: ["gpt-7.2-sample"] });
  assert.equal(catalog.modelAliases?.["gpt-6.2-sol"].shortName, "6.2 Sol");
  assert.equal(catalog.modelAliases?.["gpt-5.1-codex-max"].shortName, "5.1 Codex Max");
  assert.equal(catalog.models.find(m => m.id === "gpt-7.2-sample")?.shortName, "7.2 Sample");
  const dir = path.join(dataDir, "ai-studio");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "demo.json"), JSON.stringify({ runSettings: { model: "models/gemini-3.8-flash-lite-tts" },
    chunkedPrompt: { chunks: [{ role: "user", text: "hello" }] } }));
  host.setRootDir("aistudio", dir);
  fs.writeFileSync(path.join(dir, "image.json"), JSON.stringify({ runSettings: { model: "models/gemini-3-pro-image" },
    chunkedPrompt: { chunks: [{ role: "user", text: "sample" }] } }));
  const entries = await host.invoke<{ summary: { modelLabel: string } }[]>("aistudio", "scanSummaries");
  assert.deepEqual(entries.map(e => e.summary.modelLabel).sort(), ["Gemini 3.8 Flash-Lite TTS", "Nano Banana Pro"]);
});

test("缺可选别名仍命中缓存，异常刷新保留磁盘上的上一份合法目录，冷启动拒绝坏数据", async t => {
  const { host, dataDir, store } = fixture(t);
  const valid: PluginModelCatalog = { source: "codex", sourceMethod: "builtin", updatedAt: new Date().toISOString(),
    models: [{ id: "stable", name: "Stable" }] };
  let result: unknown = valid;
  const probe = t.mock.method(host, "invoke", async () => result);
  for (let i = 0; i < 2; i++) assert.equal((await store.getCatalog("codex")).catalog.models[0].id, "stable");
  assert.equal(probe.mock.callCount(), 1);
  const file = path.join(dataDir, "model-catalog.json");
  const before = fs.readFileSync(file, "utf8");
  for (const bad of [{ source: "different" }, { models: null }, { models: [{ id: "x" }] }, { sourceMethod: "fake" },
    { updatedAt: "invalid" }, { effortOptions: {} }, { models: [{ id: "x", name: "X", plannerOptions: [null] }] }]) {
    result = { ...valid, ...bad };
    const { catalog } = await store.getCatalog("codex", { refresh: true });
    assert.match(catalog.lastError ?? "", /目录无效/);
    assert.equal(catalog.models[0].id, "stable");
    assert.equal(fs.readFileSync(file, "utf8"), before);
  }
  const cold = new ModelCatalogStore({ dataDir: path.join(dataDir, "empty"), host });
  await assert.rejects(cold.getCatalog("codex"), /目录无效/);
  assert.equal(fs.existsSync(path.join(dataDir, "empty", "model-catalog.json")), false);
});

test("没有 wakeableChannels 的插件撤权也会同步关闭顶层和通道能力，重新授权恢复", async t => {
  const root = tempDir(t);
  const dir = path.join(root, "packages", "example");
  fs.cpSync(path.resolve("dist/plugins/antigravity"), dir, { recursive: true });
  const file = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  manifest.id = "example";
  delete manifest.sourceCapabilities.wakeableChannels;
  fs.writeFileSync(file, JSON.stringify(manifest));
  const host = new PluginHost({ builtinDir: path.dirname(dir), dataDir: root });
  t.after(() => host.dispose());
  const before = host.capabilities("example");
  assert.ok(before.supportsCreateConversation && before.channels?.some(c => c.supportsResume));
  host.setPermission("example", "spawn_cli", false);
  const after = host.capabilities("example");
  assert.equal(after.supportsCreateConversation, false);
  assert.equal(after.supportsModelSelection, false);
  assert.equal(after.channels?.length, before.channels?.length);
  for (const c of after.channels!) {
    assert.deepEqual([c.supportsCreate, c.supportsResume, c.supportsModelSelection, c.supportsEffortSelection], [false, false, false, false]);
  }
  assert.deepEqual(host.listPlugins()[0].sourceCapabilities, after);
  await assert.rejects(host.invoke("example", "buildCreatePlan", { text: "test" }), /未授权/);
  host.setPermission("example", "spawn_cli", true);
  assert.deepEqual(host.capabilities("example"), before);
});

function useFakeClaude(t: TestContext, root: string, host: PluginHost) {
  const output = path.join(root, "observed.json");
  const win = process.platform === "win32";
  const stub = path.join(root, win ? "fake.cjs" : "claude");
  fs.writeFileSync(stub, `#!${process.execPath}
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  require("node:fs").writeFileSync(${JSON.stringify(output)},
    JSON.stringify([process.env.CLAUDE_CONFIG_DIR, process.cwd(), ...process.argv.slice(2), Buffer.concat(chunks).toString("utf8")]));
});`, { mode: 0o700 });
  if (win) fs.writeFileSync(path.join(root, "claude.cmd"), '@node "%~dp0\\fake.cjs" %*\r\n');
  const oldPath = process.env.PATH;
  t.after(() => {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
  });
  process.env.PATH = root;
  const resolved = resolveCliCommand("claude", undefined, host);
  assert.equal(resolved?.prefixArgs[0] ?? resolved?.command, stub);
  return () => JSON.parse(fs.readFileSync(output, "utf8")) as string[];
}

test("独立 CLI 续跑隔离档案时，模拟助手进程收到目标账号的环境和工作目录", async t => {
  const root = tempDir(t);
  const id = "12345678-1111-4444-aaaa-111111111111";
  const profile = path.join(root, ".cc-switch", "claude-accounts", "work", ".claude");
  const dir = path.join(profile, "projects", "demo");
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, ".claude"));
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), [
    { type: "user", sessionId: id, cwd: root, message: { role: "user", content: "hello" } },
    { type: "result", sessionId: id, cwd: root },
  ].map(event => JSON.stringify(event)).join("\n") + "\n");
  const app = new ChatRoamerCore({ dataDir: path.join(root, "data"), env: { HOME: root, USERPROFILE: root } });
  t.after(() => app.dispose());
  const observed = useFakeClaude(t, root, app.host);
  const mail = await app.send(`claude:${id}`, "test", "now");
  assert.equal(mail.status, "delivered", mail.lastError);
  assert.deepEqual(observed().slice(0, 4), [profile, root, "--resume", id]);
});

const createTool = "roamer_ask";
type CreateReply = { item: ContextMail; conversationId?: string };

async function creationServer(t: TestContext, cliCreateRunner?: ArchiveHttpServerOptions["cliCreateRunner"], injectGateway = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-create-"));
  const dataDir = path.join(root, "data");
  const profile = path.join(root, ".cc-switch", "claude-accounts", "work", ".claude");
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(path.join(root, ".claude"));
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, { dataDir, env: { HOME: root, USERPROFILE: root } });
  const store = new McpConfigStore(dataDir);
  const ctx = createArchiveHttpServerWithContext({ registry, dataDir, userHome: root, port: 0, serveStatic: false,
    mcpConfigStore: store, cliCreateRunner,
    mcpGateway: injectGateway ? new McpGateway({ registry, configStore: store,
      mailbox: new ContextMailbox(dataDir, registry.pluginHost),
      cliCreateRunner: async () => { throw new Error("应使用服务端指定的新建执行器"); },
    }) : undefined,
  });
  t.after(async () => {
    await new Promise<void>(resolve => ctx.server.close(() => resolve()));
    await ctx.shutdownSupervisors();
    await ctx.mcpGateway.mailbox.drainExecutions();
    registry.pluginHost.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await store.updateConfig({ enabled: true, allowInjection: true, enabledTools: [createTool],
    exposedSources: ["claude", "codex", "antigravity"], defaultMaxHops: 5 });
  await new Promise<void>(resolve => ctx.server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(ctx.server.address() as { port: number }).port}`;
  let session = "", id = 0;
  const post = (route: string, body: unknown) => fetch(url + route, {
    method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json", Origin: url, ...(session && route === "/mcp" ? { "Mcp-Session-Id": session } : {}) },
  });
  const rpc = (method: string, params = {}) => post("/mcp", { jsonrpc: "2.0", id: ++id, method, params });
  const init = await rpc("initialize", { protocolVersion: "2025-03-26", clientInfo: { name: "codex-mcp-client", version: "1" } });
  assert.equal(init.status, 200);
  session = init.headers.get("mcp-session-id") ?? "";
  assert.ok(session);
  await init.json();
  async function listTargets() {
    const response = await rpc("tools/list");
    const { result } = await response.json() as { result: { tools: Array<{
      name: string; inputSchema: { properties: { source: { enum?: string[] } } };
    }> } };
    return result.tools.find(tool => tool.name === createTool)?.inputSchema.properties.source.enum;
  }
  async function mcp(input: Record<string, unknown>) {
    const askArgs: Record<string, unknown> = {
      source: input.source ?? input.targetSource,
      prompt: input.prompt ?? input.content,
      waitSec: 0,
      ...(input.cwd !== undefined || input.targetCwd !== undefined ? { cwd: input.cwd ?? input.targetCwd } : {}),
      ...(input.storageProfileId !== undefined || input.targetStorageProfileId !== undefined
        ? { storageProfileId: input.storageProfileId ?? input.targetStorageProfileId }
        : {}),
      ...(input.model !== undefined || input.targetModel !== undefined ? { model: input.model ?? input.targetModel } : {}),
      ...(input.effort !== undefined || input.targetEffort !== undefined ? { effort: input.effort ?? input.targetEffort } : {}),
      ...(input.serviceTier !== undefined || input.targetServiceTier !== undefined
        ? { serviceTier: input.serviceTier ?? input.targetServiceTier }
        : {}),
      ...(input.references !== undefined ? { references: input.references } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.chainId !== undefined ? { chainId: input.chainId } : {}),
      ...(input.maxHops !== undefined ? { maxHops: input.maxHops } : {}),
    };
    const response = await rpc("tools/call", { name: createTool, arguments: askArgs });
    assert.equal(response.status, 200);
    const { result } = await response.json() as { result: { isError?: boolean; content: Array<{ text: string }> } };
    const text = result.content[0].text;
    if (result.isError) throw new Error(text);
    const parsed = JSON.parse(text) as { taskId: string; conversationId?: string };
    const item = (await ctx.mcpGateway.mailbox.list()).find(entry => entry.id === parsed.taskId);
    assert.ok(item);
    return { item, ...(parsed.conversationId ? { conversationId: parsed.conversationId } : {}) } as CreateReply;
  }
  async function http(input: unknown) {
    const response = await post("/api/mailbox/create-conversation", input);
    const data = await response.json() as CreateReply & { error?: string };
    if (response.status === 400) throw new Error(data.error);
    assert.equal(response.status, 201);
    return data;
  }
  return { ...ctx, root, dataDir, profile, url, rpc, http, mcp, listTargets, mailbox: ctx.mcpGateway.mailbox };
}

test("C2 工具开关收敛：默认放行全部跨助手工具，高级设置可手动排除且重启后保持", async t => {
  const root = tempDir(t);
  const defaults = new McpConfigStore(root).getConfig().enabledTools;
  assert.ok(defaults.includes(createTool));
  assert.ok(defaults.includes("roamer_rename"));
  const file = path.join(root, "mcp-config.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      schemaRevision: 6,
      enabled: true,
      allowInjection: true,
      enabledTools: ["roamer_standby", "roamer_task"],
    }),
  );
  const store = new McpConfigStore(file);
  const customized = store.getConfig().enabledTools;
  assert.ok(customized.includes("roamer_standby") && !customized.includes(createTool));
  await store.updateConfig({ enabledTools: [...customized, createTool] });
  assert.deepEqual(new McpConfigStore(file).getConfig().enabledTools, [...customized, createTool]);
});

test("HTTP 与 MCP 通过真实插件新建，模拟 CLI 收到隔离档案、模型和引用，提交 ID 后同一任务完成", async t => {
  const { root, registry, profile, http, mcp, mailbox, mcpGateway, url } = await creationServer(t);
  const account = registry.listPlugins().find(p => p.id === "claude")?.storageProfiles?.find(p => p.rootDir === profile);
  assert.ok(account);
  const observed = useFakeClaude(t, root, registry.pluginHost);
  const input = { targetSource: "claude", targetCwd: root, workspaceMode: "bound", targetStorageProfileId: account.id,
    content: "独立新建正文", targetModel: "claude-opus-4-6[1m]", targetEffort: "high",
    references: [{ source: "codex", conversationId: "sample", title: "参考任务", turns: [1, 3] }] };
  for (const origin of ["web", "mcp"]) {
    const { item, conversationId } = origin === "web" ? await http(input) : await mcp(input);
    assert.ok(conversationId, item.lastError);
    assert.equal(item.targetConversationId, conversationId);
    assert.equal(item.isNewConversation, true);
    assert.equal(item.targetClientChannel, "cli");
    assert.equal(item.origin, origin);
    assert.deepEqual(item.references, input.references);
    if (origin === "mcp") {
      assert.equal(item.originLabel, "来自 Codex");
      assert.equal(item.maxHops, 5);
    }
    await mailbox.drainExecutions();
    const saved = (await mailbox.list()).find(entry => entry.id === item.id);
    assert.equal(saved?.status, "delivered", saved?.lastError);
    assert.equal(saved?.targetConversationId, conversationId);
    const rawObserved = observed();
    const prompt = rawObserved.at(-1)!;
    const [env, cwd, flag, ...args] = rawObserved.slice(0, -1);
    assert.deepEqual([env, cwd, flag], [profile, root, "-p"]);
    assert.match(prompt, /独立新建正文/);
    assert.match(prompt, /参考任务/);
    assert.deepEqual(args, ["--session-id", conversationId, "--model", input.targetModel, "--effort", input.targetEffort]);
  }
  const calls = mcpGateway.getStatus(url).telemetry.recentCalls.filter(call => call.toolName === createTool);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].argsSummary, "消息内容已隐藏");
});

test("MCP 新建的工具列表与直接调用同步响应授权、撤权和服务开关，拒绝时不入箱也不运行", async t => {
  let runs = 0;
  const { mcpGateway, registry, url, rpc, mcp, mailbox, root, listTargets } = await creationServer(t, async () => { runs++; });
  const input = { targetSource: "codex", targetCwd: root, content: "保密正文" };
  assert.deepEqual((await listTargets())?.sort(), ["antigravity", "claude", "codex"]);
  await mcpGateway.updateConfig({ exposedSources: ["claude", "aistudio"] }, url);
  assert.deepEqual(await listTargets(), ["claude"]);
  await assert.rejects(mcp(input), /未在主程序 MCP 配置中授权/);
  registry.pluginHost.setPermission("claude", "spawn_cli", false);
  await assert.rejects(mcp({ ...input, targetSource: "claude" }), /不支持直接新建/);
  registry.pluginHost.setPermission("claude", "spawn_cli", true);
  assert.deepEqual(await listTargets(), ["claude"]);
  const status = await mcpGateway.updateConfig({ exposedSources: ["codex"], enabledTools: ["roamer_standby"] }, url);
  assert.ok(status.availableTools.some(tool => tool.name === createTool));
  assert.ok(!status.effectiveTools.some(tool => tool.name === createTool));
  assert.equal(await listTargets(), undefined);
  await assert.rejects(mcp(input), /未在主程序 MCP 配置中启用/);
  await mcpGateway.updateConfig({ enabledTools: [createTool], allowInjection: false }, url);
  assert.equal(await listTargets(), undefined);
  assert.deepEqual(mcpGateway.getCapabilities(url).effectiveTools, []);
  await assert.rejects(mcp(input), /allowInjection/);
  await mcpGateway.updateConfig({ allowInjection: true, enabled: false }, url);
  const disabled = await rpc("tools/call", { name: createTool, arguments: { source: "codex", cwd: root, prompt: "保密正文", waitSec: 0 } });
  assert.equal(disabled.status, 503);
  assert.equal(runs, 0);
  assert.deepEqual(await mailbox.list(), []);
  assert.ok(!JSON.stringify(mcpGateway.getStatus(url).telemetry).includes(input.content));
});

test("HTTP 与 MCP 新建均拒绝无效目录、档案与启动参数", async t => {
  let runs = 0;
  const { root, http, mcp, mailbox } = await creationServer(t, async () => { runs++; });
  const input = { targetSource: "codex", targetCwd: root, content: "hello" };
  await assert.rejects(http({ ...input, targetCwd: undefined }), /选择工作目录/);
  await assert.rejects(http({ ...input, workspaceMode: "other" }), /工作区模式无效/);
  for (const create of [http, mcp]) {
    await assert.rejects(create({ ...input, targetCwd: "relative" }), /绝对路径/);
    await assert.rejects(create({ ...input, targetCwd: path.join(root, "missing") }), /工作目录不存在/);
    await assert.rejects(create({ ...input, targetStorageProfileId: "unknown" }), /存储档案不存在/);
    await assert.rejects(create({ ...input, targetModel: "--flag" }), /模型 ID|未匹配到模型/);
    await assert.rejects(create({ ...input, content: " " }), /上下文|prompt/);
  }
  assert.equal(runs, 0);
  assert.deepEqual(await mailbox.list(), []);
});

test("注入网关时 HTTP 与 MCP 无工程新建共用指定执行器，迟到 ID 绑定原任务，失败后待核对", async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const workspaces: string[] = [];
  const { dataDir, http, mcp, mailbox, getRunningTaskCount } = await creationServer(t, async (mail, opts) => {
    workspaces.push(opts.cwd!);
    await gate;
    opts.onConversationId?.(`late-${mail.origin}`);
    throw new Error("模拟迟到失败");
  }, true);
  const previous = { targetSource: "codex", targetConversationId: "prior-task" };
  const prior = await mailbox.enqueue({ ...previous, deliveryMode: "wake_on_stop", content: "旧任务" }, "web");
  assert.equal((await mailbox.claim(previous, "stop"))?.id, prior.id);
  const input = { targetSource: "codex", workspaceMode: "scratch", content: "无工程新建", targetServiceTier: "priority" };
  const scratch = path.join(dataDir, "scratch-workspaces", "codex");
  let replies: CreateReply[];
  try {
    replies = await Promise.all([http(input), mcp(input)]);
    assert.equal(getRunningTaskCount(), 2);
    assert.ok(fs.statSync(scratch).isDirectory());
    assert.equal(workspaces.length, 2);
    assert.notEqual(workspaces[0], workspaces[1]);
    assert.deepEqual(
      new Set(workspaces.map(w => path.resolve(w))),
      new Set(replies.map(r => path.resolve(scratch, r.item.id))),
    );
    for (const reply of replies) {
      assert.deepEqual(Object.keys(reply), ["item"]);
      assert.equal(reply.item.status, "running");
      assert.equal(reply.item.targetConversationId, undefined);
      assert.equal(reply.item.targetServiceTier, "priority");
      assert.notEqual(reply.item.chainId, prior.chainId);
    }
  } finally { release(); }
  await mailbox.drainExecutions();
  assert.equal(getRunningTaskCount(), 0);
  const saved = (await mailbox.list()).filter(entry => entry.isNewConversation);
  assert.equal(saved.length, 2);
  for (const { item } of replies) {
    const final = saved.find(entry => entry.id === item.id);
    assert.equal(final?.targetConversationId, `late-${item.origin}`);
    assert.equal(final?.status, "needs_review");
    assert.equal(final?.lastError, "模拟迟到失败");
  }
});

test("MCP stdio 新建任务已启动但响应中断时不自动重发", async t => {
  let response: ServerResponse;
  let launches = 0;
  const { root, server, mailbox, url } = await creationServer(t, async (_, opts) => {
    if (++launches === 1) response.destroy();
    opts.onConversationId?.(`created-${launches}`);
  });
  server.on("request", (req, res) => {
    if (req.method === "POST" && req.url === "/mcp") response = res;
  });
  const bridge = spawn(process.execPath, ["--import", "tsx", "server/mcp.ts"], {
    env: { ...process.env, HOME: root, USERPROFILE: root, ARCHIVE_DATA_DIR: root, ARCHIVE_MCP_URL: `${url}/mcp` },
    windowsHide: true, timeout: 10000,
  });
  let stdout = "";
  bridge.stdout.setEncoding("utf8").on("data", data => { stdout += data; });
  const closed = once(bridge, "close");
  bridge.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: createTool, arguments: { source: "codex", cwd: root, prompt: "只执行一次", waitSec: 0 },
  } }) + "\n");
  assert.equal((await closed)[0], 0);
  await mailbox.drainExecutions();
  assert.equal(launches, 1);
  assert.deepEqual((await mailbox.list()).map(item => item.targetConversationId), ["created-1"]);
  assert.match(JSON.parse(stdout).error.message, /核对/);
});

async function renameServer(t: TestContext) {
  const root = tempDir(t);
  const dataDir = path.join(root, "data");
  fs.mkdirSync(path.join(root, ".codex"), { recursive: true });
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    env: { HOME: root, USERPROFILE: root, CODEX_HOME: path.join(root, ".codex") },
    cliQueryRunner: async () => ({ ok: true, stdout: JSON.stringify({ jsonrpc: "2.0", id: 2, result: {} }) + "\n", stderr: "" }),
  });
  const store = new McpConfigStore(dataDir);
  const ctx = createArchiveHttpServerWithContext({ registry, dataDir, userHome: root, serveStatic: false, port: 0, mcpConfigStore: store });
  const codex = registry.getEnabledInstance("codex");
  assert.ok(codex);
  (codex as unknown as { renameConversation: (id: string, title: string) => Promise<{ id: string; title: string }> }).renameConversation = async (id, title) => ({ id, title });
  t.after(async () => {
    await new Promise<void>(resolve => ctx.server.close(() => resolve()));
    await ctx.shutdownSupervisors();
    registry.pluginHost.dispose();
  });
  await store.updateConfig({ enabled: true, allowInjection: true,
    enabledTools: ["roamer_rename", "roamer_search"],
    exposedSources: ["codex", "claude"] });
  await new Promise<void>(resolve => ctx.server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(ctx.server.address() as { port: number }).port}`;
  let rpcId = 0;
  const init = await fetch(`${url}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    jsonrpc: "2.0", id: ++rpcId, method: "initialize", params: { protocolVersion: "2025-03-26", clientInfo: { name: "codex-mcp-client", version: "1" } },
  }) });
  const sid = init.headers.get("mcp-session-id");
  assert.ok(sid);
  async function call(name: string, args: Record<string, unknown>) {
    const response = await fetch(`${url}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", "Mcp-Session-Id": sid! }, body: JSON.stringify({
      jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args },
    }) });
    return await response.json() as { result: { isError?: boolean; content: Array<{ text: string }> } };
  }
  async function listTools() {
    const response = await fetch(`${url}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", "Mcp-Session-Id": sid! }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/list" }) });
    return (await response.json() as { result: { tools: Array<{ name: string; inputSchema: { properties?: Record<string, { enum?: string[] }> } }> } }).result.tools;
  }
  return { ...ctx, root, dataDir, workspace, registry, store, url, call, listTools };
}

test("Codex 原生改名钩子只通过 app-server thread/name/set RPC，并在撤权后关闭能力", async t => {
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, ".codex"), { recursive: true });
  let request: CliQueryRequest | undefined;
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir: path.join(root, "data"), env: { HOME: root, USERPROFILE: root, CODEX_HOME: path.join(root, ".codex") },
    cliQueryRunner: async req => { request = req; return { ok: true, stdout: JSON.stringify({ jsonrpc: "2.0", id: 2, result: {} }) + "\n", stderr: "" }; },
  });
  t.after(() => registry.pluginHost.dispose());
  const renamed = await registry.pluginHost.invoke<{ id: string; title: string }>("codex", "renameConversation", "thread-001", "新标题");
  assert.deepEqual(renamed, { id: "thread-001", title: "新标题" });
  assert.equal(request?.commandKey, "codex");
  assert.deepEqual(request?.args, ["app-server", "--listen", "stdio://"]);
  const messages = request?.stdinMessages?.map(line => JSON.parse(line) as { method?: string; params?: Record<string, unknown> }) ?? [];
  assert.equal(messages[1]?.method, "thread/name/set");
  assert.deepEqual(messages[1]?.params, { threadId: "thread-001", name: "新标题" });
  assert.equal(registry.pluginHost.capabilities("codex").supportsConversationRename, true);
  registry.pluginHost.setPermission("codex", "spawn_cli", false);
  assert.equal(registry.pluginHost.capabilities("codex").supportsConversationRename, false);
  await assert.rejects(registry.pluginHost.invoke("codex", "renameConversation", "thread-001", "再次改名"), /未授权/);
});

test("HTTP 与 MCP 支持 Codex 原生改名和工作区别名，空名称清除别名且不改磁盘目录", async t => {
  const { workspace, registry, url, call, listTools, mcpGateway } = await renameServer(t);
  const initialTools = await listTools();
  const renameTool = initialTools.find(tool => tool.name === "roamer_rename");
  assert.deepEqual(renameTool?.inputSchema.properties?.source?.enum?.sort(), ["claude", "codex"]);
  const httpHeaders = { "Content-Type": "application/json", Origin: url };
  const renamed = await fetch(`${url}/api/sources/codex/conversations/thread-001/name`, { method: "PATCH", headers: httpHeaders, body: JSON.stringify({ title: "HTTP 标题" }) });
  assert.equal(renamed.status, 200);
  assert.deepEqual(await renamed.json(), { id: "thread-001", title: "HTTP 标题" });
  const alias = await fetch(`${url}/api/sources/codex/workspaces/name`, { method: "PATCH", headers: httpHeaders, body: JSON.stringify({ cwd: workspace + "\\", name: "演示项目" }) });
  assert.equal(alias.status, 200);
  const aliasBody = await alias.json() as { source: string; cwd: string; key: string; name: string; workspaceAliases: Record<string, string> };
  assert.equal(aliasBody.source, "codex");
  assert.equal(aliasBody.cwd, workspace.replaceAll("\\", "/").toLowerCase());
  assert.equal(aliasBody.name, "演示项目");
  assert.equal(aliasBody.workspaceAliases[aliasBody.key], "演示项目");
  assert.equal(fs.existsSync(workspace), true);
  const list = await fetch(`${url}/api/sources/codex/conversations`, { headers: { Origin: url } });
  assert.equal(list.status, 200);
  const listBody = await list.json() as { workspaceAliases?: Record<string, string> };
  assert.equal(listBody.workspaceAliases?.[aliasBody.key], "演示项目");
  const unsupported = await fetch(`${url}/api/sources/claude/conversations/thread-001/name`, { method: "PATCH", headers: httpHeaders, body: JSON.stringify({ title: "不应写回" }) });
  assert.equal(unsupported.status, 400);
  const mcpRename = await call("roamer_rename", { target: "conversation", source: "codex", idOrCwd: "thread-002", name: "MCP 标题" });
  assert.equal(mcpRename.result.isError, undefined);
  assert.deepEqual(JSON.parse(mcpRename.result.content[0].text), { target: "conversation", source: "codex", conversationId: "thread-002", name: "MCP 标题" });
  const mcpAlias = await call("roamer_rename", { target: "workspace", source: "codex", idOrCwd: workspace, name: "MCP 项目" });
  assert.deepEqual(JSON.parse(mcpAlias.result.content[0].text), { target: "workspace", source: "codex", cwd: aliasBody.cwd, key: aliasBody.key, name: "MCP 项目" });
  const cleared = await fetch(`${url}/api/sources/codex/workspaces/name`, { method: "PATCH", headers: httpHeaders, body: JSON.stringify({ cwd: workspace, name: "" }) });
  assert.equal(cleared.status, 200);
  assert.deepEqual((await cleared.json() as { workspaceAliases: Record<string, string> }).workspaceAliases[aliasBody.key], undefined);
  assert.equal(fs.existsSync(workspace), true);
  assert.ok((await listTools()).some(tool => tool.name === "roamer_rename"));
  await mcpGateway.updateConfig({ allowInjection: false }, url);
  assert.ok(!(await listTools()).some(tool => tool.name === "roamer_rename"));
  const blocked = await call("roamer_rename", { target: "workspace", source: "codex", idOrCwd: workspace, name: "不应写入" });
  assert.equal(blocked.result.isError, true);
  await mcpGateway.updateConfig({ allowInjection: true }, url);
  registry.pluginHost.setPermission("codex", "spawn_cli", false);
  const blockedConvRename = await call("roamer_rename", { target: "conversation", source: "codex", idOrCwd: "thread-003", name: "撤权后禁止底层改名" });
  assert.equal(blockedConvRename.result.isError, true);
  const allowedWsAlias = await call("roamer_rename", { target: "workspace", source: "codex", idOrCwd: workspace, name: "仍允许工作区别名" });
  assert.equal(allowedWsAlias.result.isError, undefined);
});

test("工作区别名按源和规范化目录隔离，并兼容旧 meta.json", async t => {
  const root = tempDir(t);
  const file = path.join(root, "meta.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, conversations: {} }));
  const store = new LocalMetaStore(file);
  const aliases = await store.updateWorkspaceAlias("codex", "C:\\Demo\\", "项目名");
  assert.equal(aliases["c:/demo"], "项目名");
  assert.deepEqual(await store.getWorkspaceAliases("claude"), {});
  assert.deepEqual(await store.getWorkspaceAliases("codex"), { "c:/demo": "项目名" });
  await store.updateWorkspaceAlias("codex", "c:/demo", "");
  assert.deepEqual(await store.getWorkspaceAliases("codex"), {});
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).version, 1);
});

test("MCP 后端能力对齐：来源运行态与模型目录、新建带标题/协作链及只读任务状态隔离", async t => {
  const root = tempDir(t);
  const dataDir = path.join(root, "data");
  const workspace = path.join(root, "empty-workspace");
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(path.join(root, ".codex"), { recursive: true });

  // 1. 验证 roamer_task 与 roamer_ask 默认开启且从旧版 archive_* 配置安全单向迁移
  const defaultTools = new McpConfigStore(dataDir).getConfig().enabledTools;
  assert.ok(defaultTools.includes("roamer_task"));
  const migratedFile = path.join(root, "legacy-mcp.json");
  fs.writeFileSync(
    migratedFile,
    JSON.stringify({
      version: 1,
      schemaRevision: 2,
      enabled: true,
      allowInjection: true,
      enabledTools: ["archive_list_sources", "archive_enqueue_context", "archive_pull_context"],
    }),
  );
  const migratedTools = new McpConfigStore(migratedFile).getConfig().enabledTools;
  assert.ok(migratedTools.includes("roamer_task"));
  assert.ok(migratedTools.includes("roamer_ask"));

  const renamedCalls: Array<{ id: string; title: string }> = [];
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    env: { HOME: root, USERPROFILE: root, CODEX_HOME: path.join(root, ".codex") },
    cliQueryRunner: async () => ({
      ok: true,
      stdout: JSON.stringify({ jsonrpc: "2.0", id: 2, result: {} }) + "\n",
      stderr: "",
    }),
  });
  const store = new McpConfigStore(dataDir);
  let nextThreadSeq = 1;
  const ctx = createArchiveHttpServerWithContext({
    registry,
    dataDir,
    userHome: root,
    serveStatic: false,
    port: 0,
    mcpConfigStore: store,
    cliCreateRunner: async (_mail, opts) => {
      opts.onConversationId?.(`new-thread-00${nextThreadSeq++}`);
    },
  });
  const codex = registry.getEnabledInstance("codex");
  assert.ok(codex);
  (
    codex as unknown as {
      renameConversation: (id: string, title: string) => Promise<{ id: string; title: string }>;
    }
  ).renameConversation = async (id, title) => {
    renamedCalls.push({ id, title });
    return { id, title };
  };
  t.after(async () => {
    await new Promise<void>(resolve => ctx.server.close(() => resolve()));
    await ctx.shutdownSupervisors();
    registry.pluginHost.dispose();
  });

  // 先不勾 roamer_ask，只授权 codex
  await store.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: ["codex"],
    enabledTools: [
      "roamer_sources",
      "roamer_task",
    ],
  });
  await new Promise<void>(resolve => ctx.server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(ctx.server.address() as { port: number }).port}`;
  let rpcId = 0;
  const init = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: ++rpcId,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", clientInfo: { name: "antigravity-mcp-client", version: "1" } },
    }),
  });
  const sid = init.headers.get("mcp-session-id");
  assert.ok(sid);
  async function call(name: string, args: Record<string, unknown>) {
    const response = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Mcp-Session-Id": sid! },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    });
    return (await response.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  }

  // 2. roamer_sources 返回 runtime、mcpPolicy 与 models 目录
  const sourcesRes = await call("roamer_sources", {});
  assert.equal(sourcesRes.result.isError, undefined);
  const sourcesJson = JSON.parse(sourcesRes.result.content[0].text) as {
    mcpPolicy: { allowInjection: boolean; allowAutoWake: boolean; askEnabled: boolean; taskEnabled: boolean };
    sources: Array<{
      id: string;
      runtime: { cliAvailable: boolean; canWakeNow: boolean; canCreateCli: boolean; canNativeRename: boolean };
      models?: { models: Array<{ id: string; label: string }> };
    }>;
  };
  assert.equal(sourcesJson.mcpPolicy.allowInjection, true);
  assert.equal(sourcesJson.mcpPolicy.allowAutoWake, true);
  assert.equal(sourcesJson.mcpPolicy.askEnabled, false);
  assert.equal(sourcesJson.mcpPolicy.taskEnabled, true);
  const codexSrc = sourcesJson.sources.find(s => s.id === "codex");
  assert.ok(codexSrc?.runtime);
  assert.equal(codexSrc.runtime.canNativeRename, true);
  assert.ok(Array.isArray(codexSrc.models?.models));

  // 3. 开启 roamer_ask 并授权 claude，验证不传 conversationId 即新建且支持 title / chainId / maxHops
  await store.updateConfig({
    exposedSources: ["codex", "claude"],
    enabledTools: [
      "roamer_sources",
      "roamer_ask",
      "roamer_task",
    ],
  });
  const createdCodexRes = await call("roamer_ask", {
    source: "codex",
    cwd: workspace,
    title: "Wave A 联调任务",
    chainId: "shared-chain-001",
    maxHops: 7,
    prompt: "请检查 Wave A 协议契约",
    waitSec: 0,
  });
  assert.equal(createdCodexRes.result.isError, undefined);
  const createdCodex = JSON.parse(createdCodexRes.result.content[0].text) as {
    taskId: string;
    conversationId?: string;
    titleApplied?: boolean;
  };
  assert.equal(createdCodex.conversationId, "new-thread-001");
  assert.equal(createdCodex.titleApplied, true);
  assert.deepEqual(renamedCalls, [{ id: "new-thread-001", title: "Wave A 联调任务" }]);

  // 4. 对不支持底层改名的源（claude）传 title 时不阻断新建，返回 titleApplied=false + titleWarning
  const createdClaudeRes = await call("roamer_ask", {
    source: "claude",
    cwd: workspace,
    title: "Claude 临时任务",
    chainId: "shared-chain-002",
    prompt: "协助核对文档",
    waitSec: 0,
  });
  assert.equal(createdClaudeRes.result.isError, undefined);
  const createdClaude = JSON.parse(createdClaudeRes.result.content[0].text) as {
    taskId: string;
    conversationId?: string;
    titleApplied?: boolean;
    titleWarning?: string;
  };
  assert.equal(createdClaude.conversationId, "new-thread-002");
  assert.equal(createdClaude.titleApplied, false);
  assert.ok(createdClaude.titleWarning);

  // 5. roamer_task (action="status") 按 taskId 与 chainId 可查，且严格隔离未授权来源（负向用例）
  const taskByIdRes = await call("roamer_task", { action: "status", taskId: createdCodex.taskId });
  assert.equal(taskByIdRes.result.isError, undefined);
  const taskById = JSON.parse(taskByIdRes.result.content[0].text) as {
    totalMatched: number;
    task: { id: string; conversationId?: string; chainId: string; maxHops: number } | null;
  };
  assert.equal(taskById.totalMatched, 1);
  assert.equal(taskById.task?.conversationId, "new-thread-001");
  assert.equal(taskById.task?.chainId, "shared-chain-001");
  assert.equal(taskById.task?.maxHops, 7);

  // 撤销 claude 授权后，不得通过 taskId 或 source 越权查询 claude 任务
  await store.updateConfig({ exposedSources: ["codex"] });
  const hiddenClaudeTask = await call("roamer_task", { action: "status", taskId: createdClaude.taskId });
  assert.equal(hiddenClaudeTask.result.isError, undefined);
  const hiddenJson = JSON.parse(hiddenClaudeTask.result.content[0].text) as {
    totalMatched: number;
    task: unknown;
  };
  assert.equal(hiddenJson.totalMatched, 0);
  assert.equal(hiddenJson.task, null);

  const deniedSourceTask = await call("roamer_task", { action: "status", source: "claude" });
  assert.equal(deniedSourceTask.result.isError, true);
});
