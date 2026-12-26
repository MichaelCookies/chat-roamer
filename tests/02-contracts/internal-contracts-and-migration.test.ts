import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { builtinHost } from "../../core/plugin-host";
import { validatePluginManifest } from "../../core/plugin-manifest";
import { BUILTIN_SOURCE_PLUGINS } from "../../server/providers/builtin";
import { SourcePluginRegistry } from "../../server/providers/registry";
import {
  resolveClientConnectionStatus,
  type ResolveClientStateInput,
} from "../../server/services/client-connection-state";
import { ContextMailbox } from "../../server/services/context-mailbox";
import * as hookConfigModule from "../../server/services/hook-config";
import { enrichMailboxItems } from "../../server/services/mailbox-view";
import { McpConfigStore } from "../../server/services/mcp-config";
import type { ClientViewStatus } from "../../shared/types";

const BANNED_CLIENT_STATUS_KEYS = [
  "hookConnected",
  "mcpConnected",
  "healthState",
  "hasLiveSession",
  "toolsReady",
  "restarting",
  "driftReason",
  "reloadReason",
  "failureReason",
  "runningProcessCount",
  "runningProcessNames",
] as const;

const REQUIRED_CLIENT_STATUS_KEYS = [
  "harness",
  "configured",
  "connected",
  "viewStatus",
  "primaryAction",
  "statusText",
  "configState",
  "hookState",
  "transportState",
  "toolSyncState",
  "processProbeState",
  "diagnostic",
] as const;

const TRANSIENT_TASK_VIEW_KEYS = [
  "canAbort",
  "waitReasonCode",
  "waitReasonText",
  "targetProgress",
] as const;

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseResolveInput(overrides: Partial<ResolveClientStateInput> = {}): ResolveClientStateInput {
  return {
    harness: "sample-client",
    displayName: "Sample Client",
    mcpEnabled: true,
    serverInstanceId: "srv-1",
    mcpConfigured: true,
    hookConfigured: true,
    bridgeRuntime: "standalone_node",
    canRestartClient: true,
    autoSyncedOnStartup: false,
    inConnectingGrace: false,
    ...overrides,
  };
}

test("契约净空 1：ClientConnectionStatus 全 16 态剥离 11 个历史字段，必选正交字段齐全且 connected 严格等价于 viewStatus === ready", () => {
  const now = Date.now();
  const readyEvidence = {
    sessionId: "sess-1",
    serverInstanceId: "srv-1",
    clientName: "Sample Client",
    transport: "stdio-bridge" as const,
    initializedAt: now - 1000,
    lastSeenAt: now,
    streamConnected: true,
    toolsListedAt: now - 500,
    listedToolsetRevision: "rev-1",
    listedToolCount: 6,
  };

  const cases: Array<{ expected: ClientViewStatus; input: ResolveClientStateInput }> = [
    { expected: "service_disabled", input: baseResolveInput({ mcpEnabled: false }) },
    {
      expected: "unconfigured",
      input: baseResolveInput({ mcpConfigured: false, hookConfigured: false }),
    },
    {
      expected: "client_disabled",
      input: baseResolveInput({ clientDisabled: true }),
    },
    {
      expected: "config_locked",
      input: baseResolveInput({
        lockError: {
          code: "CLIENT_FILE_LOCKED",
          harness: "sample-client",
          lockedFile: "/tmp/cfg.json",
          runningProcesses: [{ pid: 101, name: "sample.exe" }],
          canRestartClient: true,
          message: "配置文件被占用",
        },
      }),
    },
    {
      expected: "config_invalid",
      input: baseResolveInput({ configParseError: "JSON syntax error" }),
    },
    {
      expected: "drifted",
      input: baseResolveInput({ mcpConfigured: true, hookConfigured: false }),
    },
    {
      expected: "recovery_failed",
      input: baseResolveInput({
        mcpConfigured: false,
        hookConfigured: false,
        lastFailureMessage: "重启后重连超时",
      }),
    },
    {
      expected: "ready",
      input: baseResolveInput({
        evaluatedSession: { evidence: readyEvidence, verdict: "ready" },
      }),
    },
    {
      expected: "no_tools",
      input: baseResolveInput({
        evaluatedSession: {
          evidence: { ...readyEvidence, listedToolCount: 0 },
          verdict: "no_tools",
        },
      }),
    },
    {
      expected: "tools_stale",
      input: baseResolveInput({
        evaluatedSession: { evidence: readyEvidence, verdict: "tools_stale" },
      }),
    },
    {
      expected: "syncing_tools",
      input: baseResolveInput({
        evaluatedSession: { evidence: readyEvidence, verdict: "syncing_tools" },
      }),
    },
    {
      expected: "tools_timeout",
      input: baseResolveInput({
        evaluatedSession: { evidence: readyEvidence, verdict: "tools_timeout" },
      }),
    },
    {
      expected: "connecting",
      input: baseResolveInput({
        inConnectingGrace: true,
        processProbe: {
          state: "running",
          processes: [{ pid: 200, name: "sample.exe" }],
          observedAt: now,
          durationMs: 12,
        },
      }),
    },
    {
      expected: "disconnected_running",
      input: baseResolveInput({
        processProbe: {
          state: "running",
          processes: [{ pid: 200, name: "sample.exe" }],
          observedAt: now,
          durationMs: 12,
        },
      }),
    },
    {
      expected: "probe_unknown",
      input: baseResolveInput({
        processProbe: {
          state: "unknown",
          processes: [],
          observedAt: now,
          durationMs: 1200,
          errorCode: "timeout",
        },
      }),
    },
    {
      expected: "configured_idle",
      input: baseResolveInput({
        processProbe: {
          state: "stopped",
          processes: [],
          observedAt: now,
          durationMs: 8,
        },
      }),
    },
  ];

  for (const { expected, input } of cases) {
    const status = resolveClientConnectionStatus(input) as unknown as Record<string, unknown>;
    assert.equal(status.viewStatus, expected, `状态推导应命中 ${expected}`);

    for (const banned of BANNED_CLIENT_STATUS_KEYS) {
      assert.equal(
        banned in status,
        false,
        `[${expected}] ClientConnectionStatus 严禁残留历史兼容字段 ${banned}`,
      );
    }
    for (const reqKey of REQUIRED_CLIENT_STATUS_KEYS) {
      assert.notEqual(
        status[reqKey],
        undefined,
        `[${expected}] ClientConnectionStatus 缺少必选正交字段 ${reqKey}`,
      );
    }
    assert.equal(
      status.connected,
      expected === "ready",
      `[${expected}] connected 必须当且仅当 viewStatus === "ready" 时为 true`,
    );
  }
});

test("契约净空 2：插件包与来源能力移除 capabilities 模糊联合、externalOpenLabel、envKey 及 syncConnectedMcpEndpoint", (t) => {
  assert.equal(
    "syncConnectedMcpEndpoint" in hookConfigModule,
    false,
    "hook-config 严禁保留已废弃的 syncConnectedMcpEndpoint",
  );

  const packages = builtinHost.listPlugins();
  assert.ok(packages.length >= 5);
  for (const pkg of packages) {
    const raw = pkg as unknown as Record<string, unknown>;
    assert.equal(
      "capabilities" in raw,
      false,
      `PluginPackageSummary (${pkg.id}) 严禁保留模糊联合字段 capabilities`,
    );
    if (pkg.kind === "source") {
      assert.ok(pkg.sourceCapabilities, `数据源插件 ${pkg.id} 必须暴露 sourceCapabilities`);
      assert.equal(
        "externalOpenLabel" in (pkg.sourceCapabilities as Record<string, unknown>),
        false,
        `数据源插件 ${pkg.id} 严禁保留冗余字段 externalOpenLabel（统一走 externalOpen.actionLabel）`,
      );
    } else {
      assert.ok(pkg.exporterSpec, `导出器插件 ${pkg.id} 必须暴露 exporterSpec`);
    }
  }

  // 负向破坏用例：manifest 中携带已淘汰的 externalOpenLabel 必须被 Schema 门禁拦截
  const sampleSource = builtinHost.manifest(packages.find((p) => p.kind === "source")!.id)!;
  assert.throws(
    () =>
      validatePluginManifest({
        ...sampleSource,
        sourceCapabilities: {
          ...sampleSource.sourceCapabilities,
          externalOpenLabel: "淘汰字段回潮测试",
        },
      }),
    /externalOpenLabel/,
    "validatePluginManifest 必须拦截已淘汰的 sourceCapabilities.externalOpenLabel",
  );

  const dataDir = makeTempDir(t, "roamer-stage2-registry-");
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, { dataDir });
  t.after(() => registry.pluginHost.dispose());
  const statusRes = registry.getStatusResponse();
  for (const src of statusRes.sources) {
    for (const prof of src.storageProfiles ?? []) {
      assert.equal(
        "envKey" in (prof as unknown as Record<string, unknown>),
        false,
        `SourceStorageProfileSummary (${src.id}/${prof.id}) 严禁保留单数冗余字段 envKey（统一用 envKeys）`,
      );
    }
  }
});

test("契约净空 3：StandbyRegistry 独立内存驻留零写盘，StoredCollabTask 与 CollabTaskView 分离且旧盘单向净化迁移", async (t) => {
  const standbyModPath = "../../core/standby-registry";
  const standbyMod = (await import(standbyModPath)) as {
    StandbyRegistry: new () => {
      listSessions: (now?: number) => unknown[];
      markStopped: (addr: { targetSource: string; targetConversationId?: string }) => void;
      consumeStopped: (addr: { targetSource: string; targetConversationId?: string }) => boolean;
    };
  };
  assert.equal(typeof standbyMod.StandbyRegistry, "function", "必须提供独立的 core/standby-registry 模块");
  const reg = new standbyMod.StandbyRegistry();
  assert.deepEqual(reg.listSessions(), []);
  reg.markStopped({ targetSource: "sample", targetConversationId: "conv-1" });
  assert.equal(reg.consumeStopped({ targetSource: "sample", targetConversationId: "conv-1" }), true);
  assert.equal(reg.consumeStopped({ targetSource: "sample", targetConversationId: "conv-1" }), false);

  const dataDir = makeTempDir(t, "roamer-stage2-migration-");
  const collabId = builtinHost.collaborators()[0]!.id;
  const nowIso = new Date().toISOString();
  const futureIso = new Date(Date.now() + 3600_000).toISOString();

  // 1. 预埋混有瞬时视图脏字段与旧版 queued 新建记录的旧格式 mailbox.json
  fs.writeFileSync(
    path.join(dataDir, "mailbox.json"),
    JSON.stringify(
      {
        version: 1,
        items: [
          {
            id: "legacy-dirty-1",
            origin: "web",
            targetSource: collabId,
            targetConversationId: "11111111-2222-4333-8444-555555555555",
            content: "旧盘遗留任务正文",
            deliveryMode: "wake_on_stop",
            chainId: "chain-legacy-1",
            hopCount: 0,
            maxHops: 3,
            createdAt: nowIso,
            expiresAt: futureIso,
            status: "queued",
            canAbort: true,
            waitReasonCode: "target_busy",
            waitReasonText: "脏视图文案不应驻留磁盘",
            targetProgress: { turnCount: 88, conversationTitle: "脏进度快照" },
            unknownLegacyField: "should_be_stripped",
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );

  // 2. 预埋混有未知旧字段的旧格式 mcp.json
  fs.writeFileSync(
    path.join(dataDir, "mcp.json"),
    JSON.stringify(
      {
        version: 1,
        enabled: true,
        exposedSources: [collabId],
        allowInjection: true,
        allowAutoWake: false,
        preferredPort: 18765,
        privacy: {
          allowThoughts: true,
          allowArchived: false,
          allowInternal: false,
        },
        legacyAutoSync: true,
        deprecatedV1Flag: "drop-me",
      },
      null,
      2,
    ),
    "utf8",
  );

  const mailbox = new ContextMailbox(dataDir, builtinHost);
  const storedItems = await mailbox.list();
  assert.equal(storedItems.length, 1);
  assert.equal(storedItems[0].content, "旧盘遗留任务正文");

  for (const viewKey of [...TRANSIENT_TASK_VIEW_KEYS, "unknownLegacyField"]) {
    assert.equal(
      viewKey in (storedItems[0] as unknown as Record<string, unknown>),
      false,
      `StoredCollabTask 严禁混入瞬时派生或未知旧字段 ${viewKey}`,
    );
  }

  // 触发一次磁盘持久化后核验落盘文件同样零脏字段
  await mailbox.cancel("legacy-dirty-1");
  const rawMailboxDisk = JSON.parse(
    fs.readFileSync(path.join(dataDir, "mailbox.json"), "utf8"),
  ) as { items: Array<Record<string, unknown>> };
  for (const viewKey of [...TRANSIENT_TASK_VIEW_KEYS, "unknownLegacyField"]) {
    assert.equal(
      viewKey in rawMailboxDisk.items[0],
      false,
      `落盘 mailbox.json 严禁写回瞬时视图字段 ${viewKey}`,
    );
  }

  // 接口视图层 enrichMailboxItems 正常派生 CollabTaskView 字段
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, { dataDir });
  t.after(() => registry.pluginHost.dispose());
  const queuedItem = await mailbox.enqueue(
    {
      targetSource: collabId,
      targetConversationId: "22222222-3333-4444-8555-666666666666",
      content: "测试视图派生",
      deliveryMode: "next_prompt",
    },
    "web",
  );
  const enriched = await enrichMailboxItems([queuedItem], {
    registry,
    cli: { [collabId]: true },
    allowAutoWake: true,
    isTaskRunning: () => false,
  });
  assert.equal(enriched[0].waitReasonCode, "next_prompt");
  assert.equal(typeof enriched[0].canAbort, "boolean");

  // 验证 mcp.json 单向升级保留全部用户配置并在更新落盘后剥离未知旧键
  const mcpStore = new McpConfigStore(dataDir);
  const cfg = mcpStore.getConfig();
  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.exposedSources, [collabId]);
  assert.equal(cfg.allowInjection, true);
  assert.equal(cfg.allowAutoWake, false);
  assert.equal(cfg.preferredPort, 18765);
  assert.equal(cfg.privacy.allowThoughts, true);
  assert.equal(cfg.privacy.allowArchived, false);
  await mcpStore.updateConfig({ allowAutoWake: true });
  const rawMcpDisk = JSON.parse(
    fs.readFileSync(path.join(dataDir, "mcp.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.equal("legacyAutoSync" in rawMcpDisk, false, "mcp.json 升级落盘后须剥离旧字段 legacyAutoSync");
  assert.equal("deprecatedV1Flag" in rawMcpDisk, false, "mcp.json 升级落盘后须剥离旧字段 deprecatedV1Flag");
});
