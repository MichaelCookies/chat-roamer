import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ModelCatalogStore } from "../../core/model-catalog";
import { normalizeMailLaunchFields, safeCliToken } from "../../core/mail-address";
import {
  buildCliCreatePlan,
  buildCliLaunchArgs,
  extractConversationIdFromLine,
} from "../../core/cli-supervisor";
import { createArchiveHttpServerWithContext } from "../../server/index";
import { BUILTIN_SOURCE_PLUGINS } from "../../server/providers/builtin";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { AGY_CLI_OUTPUT_SPEC } from "../../plugins/antigravity/index";
import { CLAUDE_CLI_OUTPUT_SPEC } from "../../plugins/claude/index";
import { CODEX_CLI_OUTPUT_SPEC } from "../../plugins/codex/index";
import { parseCodexRolloutEvents } from "../../plugins/codex/parser";
import {
  formatModelDisplayName,
  inferSelectionFromConversation,
  resolveLaunchModelParams,
} from "../../shared/model-selection";
import type { ContextMail, PluginModelCatalog } from "../../shared/types";

function createTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startTestServer(t: TestContext, options: Parameters<typeof createArchiveHttpServerWithContext>[0]) {
  const ctx = createArchiveHttpServerWithContext({
    port: 0,
    serveStatic: false,
    ...options,
  });
  await new Promise<void>((resolve) => ctx.server.listen(0, "127.0.0.1", resolve));
  const addr = ctx.server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
    await ctx.mcpGateway.cli.shutdown();
    await ctx.mcpGateway.mailbox.drainExecutions();
    ctx.registry.pluginHost.dispose();
  });
  return { ...ctx, baseUrl };
}

test("safeCliToken 与 normalizeMailLaunchFields 校验模型与参数白名单并拦截注入前导横杠", () => {
  assert.equal(safeCliToken(undefined), undefined);
  assert.equal(safeCliToken("   "), undefined);
  assert.equal(safeCliToken(" gpt-5.4 "), "gpt-5.4");
  assert.equal(safeCliToken("gemini-pro-orchestrator-neon"), "gemini-pro-orchestrator-neon");
  assert.equal(safeCliToken("models/gemini-2.5:preview"), "models/gemini-2.5:preview");

  assert.throws(() => safeCliToken("-m", "模型 ID"), /非法字符/);
  assert.throws(() => safeCliToken("--dangerously-skip-permissions", "模型 ID"), /非法字符/);
  assert.throws(() => safeCliToken("bad model", "模型 ID"), /非法字符/);
  assert.throws(() => safeCliToken("a".repeat(121), "模型 ID"), /非法字符/);

  const launch = normalizeMailLaunchFields({
    targetModel: "gpt-5.3-codex",
    targetEffort: "ultra",
    targetServiceTier: "priority",
  });
  assert.deepEqual(launch, {
    targetModel: "gpt-5.3-codex",
    targetEffort: "ultra",
    targetServiceTier: "priority",
  });
});

test("extractConversationIdFromLine 准确提取三端新建会话 ID", () => {
  assert.equal(
    extractConversationIdFromLine(CODEX_CLI_OUTPUT_SPEC, '{"type":"thread.started","thread_id":"019d2043-90e5-7ef0-8a74-57c9e6c1e8b1"}'),
    "019d2043-90e5-7ef0-8a74-57c9e6c1e8b1",
  );
  assert.equal(
    extractConversationIdFromLine(CLAUDE_CLI_OUTPUT_SPEC, '{"type":"system","subtype":"init","session_id":"1f94ca35-8abe-4ec6-9bed-533ddf1c043a"}'),
    "1f94ca35-8abe-4ec6-9bed-533ddf1c043a",
  );
  assert.equal(
    extractConversationIdFromLine(AGY_CLI_OUTPUT_SPEC, "Started conversation_id: 8903c5fa-a8e5-4e70-85cd-2069fb74d28e"),
    "8903c5fa-a8e5-4e70-85cd-2069fb74d28e",
  );
});

test("Codex / Claude / Antigravity 模型发现与构建新建/续跑命令参数（全隔离模拟 CLI）", async (t) => {
  const dataDir = createTempDir(t, "v1-2-plugins-");
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    cliQueryRunner: async (req) => {
      if (req.commandKey === "codex") {
        return {
          ok: true,
          exitCode: 0,
          stderr: "",
          stdout: [
            JSON.stringify({ id: 1, result: { userAgent: "codex/0.1" } }),
            JSON.stringify({
              id: 2,
              result: {
                data: [
                  {
                    id: "gpt-6.3-astra",
                    displayName: "GPT-6.3 Astra",
                    isDefault: true,
                    defaultReasoningEffort: "high",
                    supportedReasoningEfforts: [
                      { reasoningEffort: "low" },
                      { reasoningEffort: "high" },
                      { reasoningEffort: "ultra" },
                    ],
                    serviceTiers: [{ id: "priority", name: "Fast" }],
                  },
                  {
                    id: "gpt-5.6-luna",
                    displayName: "gpt-5.6-luna",
                  },
                ],
              },
            }),
          ].join("\n"),
        };
      }
      if (req.commandKey === "agy") {
        return {
          ok: true,
          exitCode: 0,
          stderr: "",
          stdout: [
            "gemini-pro-orchestrator-neon   Orchestrator (4 Neon)",
            "gemini-pro-orchestrator        Orchestrator (4 Carbon)",
            "gemini-pro-orchestrator-argon  Orchestrator (4 Argon)",
            "gemini-4-neon-low",
            "gemini-4-neon-high",
            "gemini-4-neon-xhigh",
          ].join("\n"),
        };
      }
      return { ok: false, stdout: "", stderr: "unavailable" };
    },
  });
  t.after(() => registry.pluginHost.dispose());

  const codexCatalog = await registry.pluginHost.invoke<PluginModelCatalog>("codex", "discoverModels");
  assert.equal(codexCatalog.sourceMethod, "cli_live");
  assert.equal(codexCatalog.models[0].id, "gpt-6.3-astra");
  assert.equal(codexCatalog.models.find((m) => m.id === "gpt-5.6-luna")?.name, "5.6 Luna");
  assert.equal(codexCatalog.modelAliases?.["gpt-6.3-astra"]?.name, "6.3 Astra");
  assert.equal(codexCatalog.serviceTiers?.[0].value, "priority");
  assert.equal(codexCatalog.serviceTiers?.[0].label, "极速");
  assert.ok(codexCatalog.models[0].supportedEfforts?.some((e) => e.value === "ultra" && e.label === "究极"));

  const agyCatalog = await registry.pluginHost.invoke<PluginModelCatalog>("antigravity", "discoverModels");
  assert.equal(agyCatalog.sourceMethod, "cli_live");
  const orchestrator = agyCatalog.models.find((m) => m.id === "orchestrator");
  assert.ok(orchestrator);
  assert.deepEqual(
    orchestrator.plannerOptions?.map((p) => p.label),
    ["4 Neon", "4 Carbon", "4 Argon"],
  );

  const codexWake = await buildCliLaunchArgs("codex", "thread-1", "hello", registry.pluginHost, {
    targetModel: "gpt-6.3-astra",
    targetEffort: "ultra",
    targetServiceTier: "priority",
  });
  assert.deepEqual(codexWake.args, [
    "exec",
    "resume",
    "--skip-git-repo-check",
    "-m",
    "gpt-6.3-astra",
    "-c",
    "model_reasoning_effort=ultra",
    "-c",
    "service_tier=priority",
    "thread-1",
    "-",
  ]);

  const codexCreate = await buildCliCreatePlan("codex", {
    text: "init",
    cwd: dataDir,
    targetModel: "gpt-6.3-astra",
  }, registry.pluginHost);
  assert.ok(codexCreate.args.includes("--json") && codexCreate.args.includes("-C"));
  assert.deepEqual(codexCreate.outputParse, CODEX_CLI_OUTPUT_SPEC);

  const claudeCreate = await buildCliCreatePlan("claude", {
    text: "hello",
    targetModel: "opusplan",
    targetEffort: "max",
  }, registry.pluginHost);
  assert.ok(claudeCreate.preallocatedConversationId);
  assert.equal(claudeCreate.stdinText, "hello");
  assert.deepEqual(claudeCreate.args, [
    "-p",
    "--session-id",
    claudeCreate.preallocatedConversationId,
    "--model",
    "opusplan",
    "--effort",
    "max",
  ]);

  for (const [selection, args] of [
    [{}, []],
    [{ targetModel: "  ", targetEffort: " HIGH " }, ["--effort", "high"]],
    [{ targetEffort: "low" }, ["--effort", "low"]],
    [{ targetModel: "custom-raw" }, ["--model", "custom-raw"]],
    [{ targetModel: "gemini-4-neon", targetEffort: "xhigh" }, ["--model", "gemini-4-neon-xhigh"]],
    [{ targetModel: "gemini-4-neon-low", targetEffort: "high" }, ["--model", "gemini-4-neon-low"]],
    [{ targetModel: "orchestrator", targetEffort: "high" }, ["--model", "gemini-pro-orchestrator"]],
    [{ targetModel: "gemini-pro-orchestrator-neon", targetEffort: "high" }, ["--model", "gemini-pro-orchestrator-neon"]],
  ] as const) {
    const wake = await buildCliLaunchArgs("antigravity", "conv-1", "hi", registry.pluginHost, selection);
    assert.deepEqual(wake.args, ["--conversation", "conv-1", ...args, "-p"]);
    assert.equal(wake.stdinText, "hi");
    const create = await buildCliCreatePlan("antigravity", { ...selection, text: "hi" }, registry.pluginHost);
    assert.deepEqual(create.args, [...args, "--output-format", "stream-json", "-p"]);
    assert.equal(create.stdinText, "hi");
    assert.deepEqual(create.outputParse, AGY_CLI_OUTPUT_SPEC);
  }
});

test("ModelCatalogStore 持久化缓存、CLI 实时目录不混入退役历史型号及别名表回退映射", async (t) => {
  const dataDir = createTempDir(t, "v1-2-catalog-");
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    cliQueryRunner: async (req) => {
      if (req.commandKey === "agy") {
        return {
          ok: true,
          exitCode: 0,
          stderr: "",
          stdout: "gemini-pro-orchestrator-neon\ngemini-4-neon-high",
        };
      }
      return { ok: false, stdout: "", stderr: "" };
    },
  });
  t.after(() => registry.pluginHost.dispose());

  const store1 = new ModelCatalogStore({ dataDir, host: registry.pluginHost, allowLiveProbe: true });
  const initialAgy = await store1.getCatalog("antigravity", {
    scannedModels: ["gemini-4-neon-high", "gemini-3-custom-legacy"],
  });
  // cli_live 模式下不把历史旧会话退役型号混入可用模型列表
  assert.ok(!initialAgy.catalog.models.some((m) => m.id === "gemini-4-neon-high"));
  assert.ok(!initialAgy.catalog.models.some((m) => m.id === "gemini-3-custom-legacy"));

  // builtin 模式下将历史扫描模型并入目录并应用插件别名表美化名称
  const claudeCat = await store1.getCatalog("claude", {
    scannedModels: ["claude-opus-4-6-20260205", "claude"],
  });
  const opus46 = claudeCat.catalog.models.find((m) => m.id === "claude-opus-4-6-20260205");
  assert.equal(opus46?.name, "Claude Opus 4.6");
  assert.ok(!claudeCat.catalog.models.some((m) => m.id === "claude"));

  await store1.addCustomModel("antigravity", "experimental-model-v1");

  const store2 = new ModelCatalogStore({ dataDir, host: registry.pluginHost, allowLiveProbe: false });
  const reloaded = await store2.getCatalog("antigravity");
  assert.ok(reloaded.catalog.models.some((m) => m.id === "experimental-model-v1" && m.isCustom));
});

test("parseCodexRolloutEvents 提取末轮 reasoningEffort/serviceTier 并与具体模型推断/显式发参联动", () => {
  const detail = parseCodexRolloutEvents(
    [
      {
        lines: [
          JSON.stringify({
            timestamp: "2026-12-16T08:00:00Z",
            type: "session_meta",
            payload: { id: "019d2043-90e5-7ef0-8a74-57c9e6c1e8b1", cwd: "D:\\work\\demo" },
          }),
          JSON.stringify({
            timestamp: "2026-12-16T08:00:01Z",
            type: "turn_context",
            payload: {
              cwd: "D:\\work\\demo",
              model: "gpt-6.3-astra",
              reasoning_effort: "xhigh",
              service_tier: "priority",
            },
          }),
          JSON.stringify({
            timestamp: "2026-12-16T08:00:02Z",
            type: "event_msg",
            payload: {
              type: "item_completed",
              item: { type: "UserMessage", content: [{ type: "text", text: "Hello" }] },
            },
          }),
          JSON.stringify({
            timestamp: "2026-12-16T08:00:05Z",
            type: "event_msg",
            payload: {
              type: "item_completed",
              item: { type: "AgentMessage", content: [{ type: "text", text: "Hi!" }] },
            },
          }),
        ],
      },
    ],
    { id: "019d2043-90e5-7ef0-8a74-57c9e6c1e8b1" },
  );

  assert.equal(detail.model, "gpt-6.3-astra");
  assert.equal(detail.reasoningEffort, "xhigh");
  assert.equal(detail.serviceTier, "priority");

  const codexCatalog: PluginModelCatalog = {
    source: "codex",
    sourceMethod: "cli_live",
    updatedAt: new Date().toISOString(),
    defaultModel: "gpt-5.2",
    defaultEffort: "high",
    modelAliases: { "gpt-5.6-luna": { name: "5.6 Luna", shortName: "5.6 Luna" } },
    models: [
      {
        id: "gpt-5.2",
        name: "5.2",
        shortName: "5.2",
        isDefault: true,
        defaultEffort: "high",
        supportedEfforts: [{ value: "medium", label: "中" }, { value: "high", label: "高" }],
      },
      {
        id: "gpt-6.3-astra",
        name: "6.3 Astra",
        shortName: "6.3 Astra",
        defaultEffort: "high",
        supportedEfforts: [
          { value: "high", label: "高" },
          { value: "xhigh", label: "极高" },
        ],
      },
    ],
    serviceTiers: [{ value: "priority", label: "极速" }],
  };

  const inferred = inferSelectionFromConversation(detail, codexCatalog);
  assert.deepEqual(inferred, {
    modelId: "gpt-6.3-astra",
    planner: "",
    effort: "xhigh",
    serviceTier: "priority",
  });
  assert.deepEqual(
    resolveLaunchModelParams({
      catalog: codexCatalog,
      selectedModelId: inferred.modelId,
      selectedPlanner: inferred.planner,
      selectedEffort: inferred.effort,
      selectedServiceTier: inferred.serviceTier,
    }),
    {
      targetModel: "gpt-6.3-astra",
      targetEffort: "xhigh",
      targetServiceTier: "priority",
    },
  );
  assert.equal(formatModelDisplayName("gpt-5.6-luna", codexCatalog).name, "5.6 Luna");

  const agyCatalog: PluginModelCatalog = {
    source: "antigravity",
    sourceMethod: "cli_live",
    updatedAt: new Date().toISOString(),
    defaultModel: "orchestrator",
    models: [
      {
        id: "orchestrator",
        name: "Orchestrator",
        plannerOptions: [{ value: "gemini-pro-orchestrator-neon", label: "4 Neon", model: "gemini-pro-orchestrator-neon" }],
      },
      {
        id: "gemini-4-neon",
        name: "4 Neon",
        defaultEffort: "medium",
        supportedEfforts: [{ value: "medium", label: "中" }, { value: "high", label: "高" }],
      },
    ],
  };
  const decomposed = inferSelectionFromConversation(
    { ...detail, source: "antigravity", model: "gemini-4-neon-high", reasoningEffort: undefined, serviceTier: undefined },
    agyCatalog,
  );
  assert.deepEqual(decomposed, {
    modelId: "gemini-4-neon",
    planner: "",
    effort: "high",
    serviceTier: "",
  });
});

test("HTTP 路由 /api/sources/:id/models、models/custom 与 /api/mailbox/create-conversation 端到端链路", async (t) => {
  const dataDir = createTempDir(t, "v1-2-http-data-");
  const workspaceDir = createTempDir(t, "v1-2-http-cwd-");
  const missingDir = path.join(dataDir, "non-existent-workspace");

  let launchedArgs: { targetModel?: string; targetEffort?: string; targetServiceTier?: string } | undefined;

  const { baseUrl, mcpGateway } = await startTestServer(t, {
    dataDir,
    cliQueryRunner: async (req) => {
      if (req.commandKey === "codex") {
        return {
          ok: true,
          exitCode: 0,
          stderr: "",
          stdout: [
            JSON.stringify({ id: 1, result: {} }),
            JSON.stringify({
              id: 2,
              result: {
                data: [
                  {
                    id: "gpt-6.3-astra",
                    displayName: "GPT-6.3 Astra",
                    isDefault: true,
                    supportedReasoningEfforts: [{ reasoningEffort: "high" }, { reasoningEffort: "ultra" }],
                    serviceTiers: [{ id: "priority", name: "Fast" }],
                  },
                ],
              },
            }),
          ].join("\n"),
        };
      }
      return { ok: false, stdout: "", stderr: "" };
    },
    cliCreateRunner: async (mail, opts) => {
      launchedArgs = {
        targetModel: mail.targetModel,
        targetEffort: mail.targetEffort,
        targetServiceTier: mail.targetServiceTier,
      };
      opts.onConversationId?.("created-conv-001");
    },
  });

  const modelsRes = await fetch(`${baseUrl}/api/sources/codex/models?refresh=1`);
  assert.equal(modelsRes.status, 200);
  const modelsBody = (await modelsRes.json()) as { catalog: PluginModelCatalog };
  assert.equal(modelsBody.catalog.models[0].id, "gpt-6.3-astra");

  const badCustomRes = await fetch(`${baseUrl}/api/sources/codex/models/custom`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelId: "--bad-flag" }),
  });
  assert.equal(badCustomRes.status, 400);

  const customRes = await fetch(`${baseUrl}/api/sources/codex/models/custom`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelId: "gpt-custom-pro" }),
  });
  assert.equal(customRes.status, 200);
  const customBody = (await customRes.json()) as { catalog: PluginModelCatalog };
  assert.ok(customBody.catalog.models.some((m) => m.id === "gpt-custom-pro" && m.isCustom));

  const badCwdRes = await fetch(`${baseUrl}/api/mailbox/create-conversation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({
      targetSource: "codex",
      targetCwd: missingDir,
      content: "hello",
    }),
  });
  assert.equal(badCwdRes.status, 400);

  const createRes = await fetch(`${baseUrl}/api/mailbox/create-conversation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({
      targetSource: "codex",
      targetCwd: workspaceDir,
      content: "创建首个任务",
      targetModel: "gpt-6.3-astra",
      targetEffort: "ultra",
      targetServiceTier: "priority",
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { conversationId?: string; item: { id: string; isNewConversation?: boolean } };
  assert.equal(created.conversationId, "created-conv-001");
  assert.equal(created.item.isNewConversation, true);
  assert.deepEqual(launchedArgs, {
    targetModel: "gpt-6.3-astra",
    targetEffort: "ultra",
    targetServiceTier: "priority",
  });

  await mcpGateway.mailbox.drainExecutions();
  const persisted = (await mcpGateway.mailbox.list()).find((m) => m.id === created.item.id);
  assert.equal(persisted?.targetConversationId, "created-conv-001");
  assert.equal(persisted?.status, "delivered");
});


test("创建 HTTP 首次等待超时只返回任务 ID，按同一个 item.id 跟踪迟到绑定与最终失败", async t => {
  const dataDir = createTempDir(t, "v121-http-");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { baseUrl, mcpGateway, registry } = await startTestServer(t, {
    dataDir, userHome: dataDir,
    cliCreateRunner: async (_, opts) => {
      await gate;
      opts.onConversationId?.("created-late");
      throw new Error("模拟迟到失败");
    },
  });
  // 获取信箱时不探测任何本机助手的安装路径。
  t.mock.method(registry.pluginHost, "collaborators", () => []);
  let id: string;
  try {
    const response = await fetch(`${baseUrl}/api/mailbox/create-conversation`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ targetSource: "antigravity", targetCwd: dataDir, content: "测试" }),
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, 201);
    const body = await response.json() as { item: ContextMail; conversationId?: string };
    assert.deepEqual(Object.keys(body), ["item"]);
    assert.equal(body.item.status, "running");
    assert.equal(body.item.targetConversationId, undefined);
    id = body.item.id;
    assert.ok(id);
  } finally { release(); }
  await mcpGateway.mailbox.drainExecutions();
  const response = await fetch(`${baseUrl}/api/mailbox`);
  const { items } = await response.json() as { items: ContextMail[] };
  const item = items.find(m => m.id === id);
  assert.equal(item?.targetConversationId, "created-late");
  assert.equal(item?.status, "needs_review");
  assert.equal(item?.lastError, "模拟迟到失败");
});
