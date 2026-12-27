import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { flushPromises, mount } from "@vue/test-utils";
import type {
  ClientConnectionStatus,
  ContextMail,
  ConversationDetail,
  Harness,
  McpConfig,
  SourcePluginSummary,
} from "../../shared/types";
import { useSourcesStore } from "../../src/stores/sources";
import { useReaderCollaboration } from "../../src/composables/useReaderCollaboration";
import AppHeader from "../../src/components/AppHeader.vue";
import McpClientConnectSection from "../../src/components/McpClientConnectSection.vue";
import PendingMailCard from "../../src/components/PendingMailCard.vue";
import QueueDialog from "../../src/components/QueueDialog.vue";
import ReaderStreamTailTasks from "../../src/components/reader/ReaderStreamTailTasks.vue";
import ReaderFloatingDock from "../../src/components/reader/ReaderFloatingDock.vue";
import { isInlineStopUnobstructed } from "../../src/lib/reader-stop-handoff";

function makeSyntheticPlugins(): SourcePluginSummary[] {
  return [
    {
      id: "alpha",
      name: "Alpha CLI",
      title: "Alpha CLI 本地对话",
      description: "支持后台命令行唤醒与会话改名的协作插件",
      icon: "<svg></svg>",
      enabled: true,
      rootDir: "/tmp/isolated/alpha",
      defaultDirHint: "~/.alpha",
      dirExists: true,
      capabilities: {
        supportsCollaboration: true,
        supportsCreateConversation: true,
        supportsModelSelection: true,
        supportsConversationRename: true,
        wakeableChannels: ["cli", "desktop"],
      },
    },
    {
      id: "beta",
      name: "Beta IDE",
      title: "Beta IDE 桌面对话",
      description: "通过配置热变更自动重载的 IDE 插件",
      icon: "<svg></svg>",
      enabled: true,
      rootDir: "/tmp/isolated/beta",
      defaultDirHint: "~/.beta",
      dirExists: true,
      capabilities: {
        supportsCollaboration: true,
        supportsCreateConversation: true,
        supportsModelSelection: true,
        wakeableChannels: ["cli"],
      },
    },
    {
      id: "gamma",
      name: "Gamma Docs",
      title: "Gamma 静态归档",
      description: "纯只读静态历史归档",
      icon: "<svg></svg>",
      enabled: true,
      rootDir: "/tmp/isolated/gamma",
      defaultDirHint: "~/.gamma",
      dirExists: true,
      capabilities: {},
    },
  ];
}

function makeClientStatus(
  harness: Harness,
  overrides: Partial<ClientConnectionStatus>,
): ClientConnectionStatus {
  const viewStatus = overrides.viewStatus ?? "unconfigured";
  return {
    harness,
    configured: viewStatus !== "unconfigured",
    connected: viewStatus === "ready",
    viewStatus,
    statusText: "",
    configState: viewStatus === "unconfigured" ? "unconfigured" : "valid",
    hookState: viewStatus === "unconfigured" ? "unconfigured" : "valid",
    transportState: viewStatus === "ready" ? "connected" : "offline",
    toolSyncState: viewStatus === "ready" ? "ready" : "not_started",
    processProbeState: viewStatus === "ready" || viewStatus === "disconnected_running" ? "running" : "stopped",
    primaryAction: "none",
    loadedToolCount: viewStatus === "ready" ? 7 : undefined,
    canRestartClient: true,
    serverReloadMode: "manual",
    preferredTerminateMode: "graceful_then_force",
    diagnostic: {
      serverInstanceId: "srv-test-1",
      configState: viewStatus === "unconfigured" ? "unconfigured" : "valid",
      hookState: viewStatus === "unconfigured" ? "unconfigured" : "valid",
      processState: "stopped",
      bridgeRuntime: "standalone_node",
      streamConnected: viewStatus === "ready",
      toolSyncState: viewStatus === "ready" ? "ready" : "not_started",
      syncedToolCount: viewStatus === "ready" ? 7 : 0,
    },
    ...overrides,
  };
}

function makeMcpConfig(overrides: Partial<McpConfig> = {}): McpConfig {
  return {
    enabled: true,
    exposedSources: ["alpha", "beta", "gamma"],
    enabledTools: [
      "roamer_sources",
      "roamer_search",
      "roamer_read",
      "roamer_ask",
      "roamer_task",
      "roamer_standby",
      "roamer_rename",
    ],
    allowInjection: true,
    allowAutoWake: true,
    defaultSendMode: "auto",
    defaultMaxHops: 4,
    preferredPort: 18290,
    cliIdleTimeoutMin: 30,
    cliHardTimeoutMin: 180,
    privacy: {
      allowArchived: true,
      allowInternal: false,
      allowThoughts: false,
    },
    ...overrides,
  };
}

function makeMail(overrides: Partial<ContextMail> & { id: string }): ContextMail {
  return {
    targetSource: "alpha" as Harness,
    targetConversationId: "conv-alpha-001",
    targetTitle: "统一架构验收会话",
    targetClientChannel: "cli",
    origin: "mcp",
    originLabel: "来自 Beta IDE",
    deliveryMode: "wake_on_stop",
    chainId: "chain-001",
    hopCount: 1,
    maxHops: 3,
    content: "请核对五层单向依赖门禁与运行时测试覆盖。",
    status: "queued",
    createdAt: "2026-12-27T04:00:00.000Z",
    expiresAt: "2026-12-28T04:00:00.000Z",
    ...overrides,
  };
}

function makeTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "home", component: { template: "<div />" } },
      { path: "/source/:sourceId", name: "overview", component: { template: "<div />" } },
      { path: "/read/:sourceId/:id", name: "reader", component: { template: "<div />" } },
    ],
  });
}

function resetSourcesStore() {
  const sources = useSourcesStore();
  sources.state.plugins = makeSyntheticPlugins();
  sources.state.mcpStatus = null;
  sources.state.clientConnections = null;
  sources.state.mailboxView = {
    items: [],
    standbySessions: [],
    cli: { alpha: true, beta: true },
  };
  return sources;
}

after(async () => {
  await closeSharedDomWindow();
});

test("前端运行时契约 1：AppHeader 顶栏 MCP 五态（off/idle/preparing/warn/ready）与协作队列徽章实时流转且壳层零双入口", async (t) => {
  const env = setupDomTestEnv();
  const router = makeTestRouter();
  t.after(() => env.cleanup());
  const sources = resetSourcesStore();
  await router.push("/source/alpha");
  await router.isReady();

  let openedMcp = 0;
  let openedQueue = 0;
  let openedSearch = 0;

  const wrapper = mount(AppHeader, {
    global: { plugins: [router] },
    props: {
      onOpenSearch: () => {
        openedSearch += 1;
      },
      onOpenQueue: () => {
        openedQueue += 1;
      },
      onOpenMcp: () => {
        openedMcp += 1;
      },
    },
  });
  t.after(() => wrapper.unmount());

  // 1. off 态：MCP 未开启
  sources.state.mcpStatus = {
    config: makeMcpConfig({ enabled: false }),
    endpoint: "http://127.0.0.1:18290/mcp",
    sseEndpoint: "http://127.0.0.1:18290/mcp/sse",
    capabilitiesEndpoint: "http://127.0.0.1:18290/api/mcp/capabilities",
    stdioCommand: "node",
    stdioArgs: [],
    stdioEnv: {},
    stdioEntryPath: "/tmp/mcp.mjs",
    protocolVersions: ["2025-11-25"],
    availableSources: sources.state.plugins,
    effectiveSources: [],
    availableTools: [],
    effectiveTools: [],
    telemetry: { activeStreams: 0, totalCalls: 0, blockedCalls: 0, sessions: [], recentCalls: [] },
  };
  await nextTick();
  const mcpBtn = () => wrapper.get(".header-mcp-btn");
  assert.ok(mcpBtn().classes().includes("is-off"));
  assert.equal(mcpBtn().text().trim(), "助手连接");

  // 2. idle 态：MCP 已开启，客户端仅写入配置尚未启动
  sources.state.mcpStatus = {
    ...sources.state.mcpStatus,
    config: makeMcpConfig({ enabled: true }),
    effectiveSources: sources.state.plugins.map((p) => ({
      id: p.id,
      name: p.name,
      title: p.title,
      dirExists: true,
      capabilities: p.capabilities,
    })),
  };
  sources.state.clientConnections = {
    activePort: 18290,
    preferredPort: 18290,
    clients: {
      alpha: makeClientStatus("alpha" as Harness, { viewStatus: "configured_idle" }),
      beta: makeClientStatus("beta" as Harness, { viewStatus: "unconfigured" }),
    } as Record<Harness, ClientConnectionStatus>,
  };
  await nextTick();
  assert.ok(mcpBtn().classes().includes("is-idle"));

  // 3. preparing 态：客户端已握手正在加载工具列表，必须渲染内联 Spinner
  sources.state.clientConnections = {
    activePort: 18290,
    preferredPort: 18290,
    clients: {
      alpha: makeClientStatus("alpha" as Harness, { viewStatus: "syncing_tools" }),
      beta: makeClientStatus("beta" as Harness, { viewStatus: "unconfigured" }),
    } as Record<Harness, ClientConnectionStatus>,
  };
  await nextTick();
  assert.ok(mcpBtn().classes().includes("is-preparing"));
  assert.equal(mcpBtn().find(".md3e-inline-spinner").exists(), true, "同步工具态必须显示内联加载旋转指示器");
  assert.equal(mcpBtn().text().trim(), "助手准备中");

  // 4. warn 态：客户端正在运行但连接掉线
  sources.state.clientConnections = {
    activePort: 18290,
    preferredPort: 18290,
    clients: {
      alpha: makeClientStatus("alpha" as Harness, { viewStatus: "disconnected_running" }),
      beta: makeClientStatus("beta" as Harness, { viewStatus: "unconfigured" }),
    } as Record<Harness, ClientConnectionStatus>,
  };
  await nextTick();
  assert.ok(mcpBtn().classes().includes("is-warn"));

  // 5. ready 态：1/2 已挂载工具，显示比例标签且不含中间点
  sources.state.clientConnections = {
    activePort: 18290,
    preferredPort: 18290,
    clients: {
      alpha: makeClientStatus("alpha" as Harness, { viewStatus: "ready", loadedToolCount: 7 }),
      beta: makeClientStatus("beta" as Harness, { viewStatus: "configured_idle" }),
    } as Record<Harness, ClientConnectionStatus>,
  };
  await nextTick();
  assert.ok(mcpBtn().classes().includes("is-on"));
  assert.equal(mcpBtn().text().trim(), "助手连接 1/2");
  assert.equal(wrapper.text().includes("·"), false, "顶栏严禁出现中间点拼接");

  // 6. 协作队列徽章 = 进行中任务 + 原地待命会话，且存在 needs_review 时标记告警类
  const nowIso = new Date().toISOString();
  sources.state.mailboxView = {
    items: [
      makeMail({ id: "m-run", status: "running", executionPhase: "running_turn" }),
      makeMail({ id: "m-rev", status: "needs_review", timeoutKind: "idle" }),
    ],
    standbySessions: [
      {
        source: "beta" as Harness,
        conversationId: "conv-beta-1",
        state: "waiting",
        startedAt: nowIso,
        updatedAt: nowIso,
        expiresAt: nowIso,
      },
    ],
    cli: { alpha: true, beta: true },
  };
  await nextTick();
  const queueBtn = wrapper.get(".header-queue-btn");
  const queueBadge = queueBtn.get(".header-queue-badge");
  assert.ok(queueBadge.classes().includes("is-alert"), "存在待核对中断任务时队列徽章必须高亮告警态");
  assert.equal(queueBadge.text().trim(), "3");

  // 7. 顶栏交互触发与壳层职责唯一归口（顶栏不含源切换器或全局设置按钮）
  await mcpBtn().trigger("click");
  await queueBtn.trigger("click");
  await wrapper.get(".header-search-pill").trigger("click");
  assert.deepEqual([openedMcp, openedQueue, openedSearch], [1, 1, 1]);
  assert.equal(
    wrapper.findAll("button").some((b) => (b.attributes("aria-label") || "").includes("全局设置")),
    false,
  );
});

test("前端运行时契约 2：McpClientConnectSection 多态动作矩阵与 config_change 宿主严禁诱导自杀重启", async (t) => {
  const env = setupDomTestEnv();
  t.after(() => env.cleanup());
  const sources = resetSourcesStore();

  const clients = {
    beta: makeClientStatus("beta" as Harness, {
      viewStatus: "ready",
      loadedToolCount: 7,
      serverReloadMode: "config_change",
      canRestartClient: true,
    }),
    alpha: makeClientStatus("alpha" as Harness, {
      viewStatus: "disconnected_running",
      statusText: "尚未建立连接（Alpha CLI 正在运行）",
      primaryAction: "reconnect",
      serverReloadMode: "manual",
      canRestartClient: true,
      diagnostic: {
        serverInstanceId: "srv-test-1",
        configState: "valid",
        hookState: "valid",
        processState: "running",
        processProbeMs: 14,
        bridgeRuntime: "standalone_node",
        streamConnected: false,
        toolSyncState: "not_started",
        syncedToolCount: 0,
      },
    }),
    gamma: makeClientStatus("gamma" as Harness, {
      viewStatus: "drifted",
      statusText: "连接配置需要更新",
      primaryAction: "repair_config",
      serverReloadMode: "manual",
    }),
    delta: makeClientStatus("delta" as Harness, {
      viewStatus: "unconfigured",
      configured: false,
      configState: "unconfigured",
      hookState: "unconfigured",
      primaryAction: "connect",
    }),
  } as Record<Harness, ClientConnectionStatus>;

  env.setFetchHandler((url) => {
    if (url.startsWith("/api/clients")) {
      return { clients };
    }
    return undefined;
  });

  const notices: string[] = [];
  const router = makeTestRouter();
  const wrapper = mount(McpClientConnectSection, {
    global: { plugins: [router] },
    props: {
      assistantList: [
        { id: "beta" as Harness, name: "Beta IDE" },
        { id: "alpha" as Harness, name: "Alpha CLI" },
        { id: "gamma" as Harness, name: "Gamma Client" },
        { id: "delta" as Harness, name: "Delta Blank" },
      ],
      clients,
      saving: false,
      runWithTaskProbe: async (_label: string, task: () => Promise<void>) => {
        await task();
      },
      onNotice: (msg: string) => {
        if (msg) notices.push(msg);
      },
    },
  });
  t.after(() => wrapper.unmount());

  const rows = wrapper.findAll(".assistant-connect-item");
  assert.equal(rows.length, 4);
  const findMoreBtn = (rowIdx: number, label: string) =>
    rows[rowIdx].findAll("button").find((b) => b.attributes("aria-label") === `${label} 更多操作`);

  // 1. Beta IDE (ready + config_change)：显示「已连接（已同步 7 个工具）」，无主 CTA 按钮，且打开 ... 菜单绝不渲染「重启 Beta IDE」
  assert.ok(rows[0].text().includes("已连接（已同步 7 个工具）"));
  const betaMore = findMoreBtn(0, "Beta IDE");
  assert.ok(betaMore);
  await betaMore.trigger("click");
  await nextTick();
  assert.ok(rows[0].text().includes("查看连接诊断"));
  assert.equal(
    rows[0].text().includes("重启 Beta IDE"),
    false,
    "C7 荒谬态禁令：serverReloadMode=config_change 在常规状态下严禁渲染重启宿主客户端菜单项",
  );

  // 2. Alpha CLI (disconnected_running + manual)：主按钮为「重新连接」，且 ... 菜单保留「重启 Alpha CLI」；展开诊断卡不含中间点
  assert.ok(rows[1].text().includes("尚未建立连接（Alpha CLI 正在运行）"));
  assert.ok(rows[1].text().includes("重新连接"));
  const alphaMore = findMoreBtn(1, "Alpha CLI");
  assert.ok(alphaMore);
  await alphaMore.trigger("click");
  await nextTick();
  assert.ok(rows[1].text().includes("重启 Alpha CLI"));
  const diagMenuBtn = rows[1]
    .findAll("button")
    .find((b) => b.text().includes("查看连接诊断"));
  assert.ok(diagMenuBtn);
  await diagMenuBtn.trigger("click");
  await nextTick();
  const diagCard = rows[1].get(".assistant-connect-diag");
  assert.ok(diagCard.text().includes("独立 Node.js 桥接"));
  assert.ok(diagCard.text().includes("运行中（14ms）"));
  assert.equal(diagCard.text().includes("·"), false);

  // 3. Gamma Client (drifted)：主按钮显示「更新配置」，点击后调用 /api/clients/connect 写入更新
  const updateBtn = rows[2].findAll("button").find((b) => b.text().trim() === "更新配置");
  assert.ok(updateBtn, "配置漂移态必须渲染『更新配置』主操作");
  await updateBtn.trigger("click");
  await flushPromises();
  assert.ok(
    env.fetchCalls.some(
      (c) =>
        c.url === "/api/clients/connect" &&
        c.method === "POST" &&
        (c.body as { harness?: string; action?: string })?.harness === "gamma" &&
        (c.body as { action?: string })?.action === "install",
    ),
  );
  assert.ok(notices.some((n) => n.includes("已同步 Gamma Client 配置文件")));

  // 4. Delta Blank (unconfigured)：仅显示「一键连接」，不渲染 ... 更多菜单
  assert.ok(rows[3].findAll("button").some((b) => b.text().trim() === "一键连接"));
  assert.equal(Boolean(findMoreBtn(3, "Delta Blank")), false);
  void sources;
});

test("前端运行时契约 3：PendingMailCard 双阶段新建流转、paused_hop_limit 去重操作与 needs_review 二次确认互斥", async (t) => {
  const env = setupDomTestEnv();
  t.after(() => env.cleanup());
  resetSourcesStore();

  // 1. 双阶段新建：creating_session -> running_turn 立即脱离「正在创建会话」
  const creatingMail = makeMail({
    id: "m-new",
    isNewConversation: true,
    targetConversationId: undefined,
    status: "running",
    executionPhase: "creating_session",
    content:
      "单段超长提问标题前缀去重验证：请详细检查新建会话在拿到真实会话 ID 后是否立即从创建阶段切换到首轮执行阶段，并且下方正文摘要严格只展示六十八字之后的续接后半句而不上下复读开头前缀。",
  });
  const card = mount(PendingMailCard, {
    props: {
      item: creatingMail,
      scope: "global",
      running: true,
      canRunNow: true,
      busy: false,
      hintText: "",
    },
  });
  t.after(() => card.unmount());

  assert.ok(card.text().includes("正在创建会话"));
  assert.ok(card.findAll("button").some((b) => b.text().trim() === "停止运行"));
  assert.ok(card.findAll("button").some((b) => b.text().trim() === "探测对方状态"));
  // 单段长消息摘要必须以续接省略号开头，绝不原样复读首句开头
  const excerptText = card.get(".pending-mail-excerpt").text().trim();
  assert.ok(excerptText.startsWith("…"), `单段长消息摘要应仅续接后半句，实际为: ${excerptText}`);
  assert.equal(excerptText.includes("单段超长提问标题前缀去重验证"), false);

  await card.setProps({
    item: {
      ...creatingMail,
      targetConversationId: "conv-alpha-999",
      executionPhase: "running_turn",
      targetProgress: { activityState: "writing", toolCallCount: 9 },
    },
  });
  assert.equal(card.text().includes("正在创建会话"), false, "拿到会话 ID 后严禁继续卡在『正在创建会话』");
  assert.ok(card.text().includes("首轮执行中（9 步）"));

  // 2. C6 paused_hop_limit：状态标签、单次提示条无三重复读，支持探测与重置运行
  const hopItem = makeMail({
    id: "m-hop",
    status: "paused_hop_limit",
    hopCount: 3,
    maxHops: 3,
    waitReasonCode: "hop_limit",
    waitReasonText: "已达连续联动上限（3/3 轮），等待确认继续",
  });
  await card.setProps({
    item: hopItem,
    running: false,
    canRunNow: true,
    probeSummary: "漫游机后台进程未运行  目标对话当前空闲（最近写入 4 秒前）",
  });
  const occurrences = card.text().split("3/3 轮").length - 1;
  assert.equal(occurrences, 1, "轮次上限提示在整张卡片内只允许出现一次，严禁在副标题与提示条重复复读");
  assert.ok(card.text().includes("目标对话当前空闲（最近写入 4 秒前）"));

  const resetBtn = card.findAll("button").find((b) => b.text().trim() === "重置本轮并立即运行");
  const probeBtn = card.findAll("button").find((b) => b.text().trim() === "探测对方状态");
  assert.ok(resetBtn);
  assert.ok(probeBtn);
  await probeBtn.trigger("click");
  await resetBtn.trigger("click");
  assert.equal(card.emitted("probe-peer")?.length, 1);
  assert.equal(card.emitted("reset-hops")?.length, 1);

  // 3. needs_review：首次点「放弃」或「重新发送」仅进入内联二次确认态（互斥），二次点击才真正派发事件
  const reviewItem = makeMail({
    id: "m-review",
    status: "needs_review",
    timeoutKind: "idle",
  });
  await card.setProps({
    item: reviewItem,
    running: false,
    canRunNow: true,
    blockedQueuedCount: 2,
    probeSummary: "",
  });
  assert.ok(card.text().includes("长时间无进展，需确认"));
  assert.ok(card.text().includes("下方还有 2 条消息暂未发出"));
  assert.ok(card.findAll("button").some((b) => b.text().trim() === "确认已完成，继续下一条"));

  const retryBtn1 = card.findAll("button").find((b) => b.text().trim() === "重新发送")!;
  await retryBtn1.trigger("click");
  assert.equal(card.emitted("retry-review"), undefined, "首次点击重新发送必须进入二次确认，禁止直接重跑");
  assert.ok(card.findAll("button").some((b) => b.text().trim() === "确认重新发送？"));

  // 切换到点击「放弃」时，自动互斥取消「确认重新发送？」态
  const abandonBtn1 = card.findAll("button").find((b) => b.text().trim() === "放弃")!;
  await abandonBtn1.trigger("click");
  assert.equal(card.findAll("button").some((b) => b.text().trim() === "确认重新发送？"), false);
  const confirmAbandonBtn = card.findAll("button").find((b) => b.text().trim() === "确认放弃？")!;
  assert.ok(confirmAbandonBtn);
  await confirmAbandonBtn.trigger("click");
  assert.deepEqual(card.emitted("resolve-review")?.[0], ["cancel"]);
});

test("前端运行时契约 4：QueueDialog 进行中因果排序、阻塞期禁合并发送与历史记录一键清空确认弹窗闭环", async (t) => {
  const env = setupDomTestEnv();
  const sources = resetSourcesStore();
  let wrapper: ReturnType<typeof mount> | null = null;
  t.after(() => {
    wrapper?.unmount();
    env.cleanup();
  });

  let currentItems: ContextMail[] = [
    // 故意将排队项放在数组前面、待确认项放在后面，验证前端真实 DOM 渲染按「待确认 -> 排队」因果顺序排列
    makeMail({
      id: "q-blocked-1",
      targetTitle: "Alpha CLI 01a2f222",
      status: "queued",
      waitReasonCode: "blocked_by_review",
      waitReasonText: "等待上方已暂停的任务确认后再发送",
      content: "第一条被阻塞的补充说明",
      createdAt: "2026-12-27T04:02:00.000Z",
    }),
    makeMail({
      id: "q-blocked-2",
      targetTitle: "Alpha CLI 01a2f222",
      status: "queued",
      waitReasonCode: "blocked_by_review",
      waitReasonText: "等待上方已暂停的任务确认后再发送",
      content: "第二条被阻塞的补充说明",
      createdAt: "2026-12-27T04:03:00.000Z",
    }),
    makeMail({
      id: "q-review-head",
      targetTitle: "Alpha CLI 01a2f222",
      status: "needs_review",
      timeoutKind: "idle",
      content: "阻塞队头的超时任务",
      createdAt: "2026-12-27T04:01:00.000Z",
    }),
    makeMail({
      id: "h-delivered-1",
      status: "delivered",
      deliveredBy: "cli",
      content: "已完成的历史任务一",
      createdAt: "2026-12-27T03:00:00.000Z",
      deliveredAt: "2026-12-27T03:01:00.000Z",
    }),
    makeMail({
      id: "h-cancelled-2",
      status: "cancelled",
      content: "已撤销的历史任务二",
      createdAt: "2026-12-27T03:05:00.000Z",
    }),
  ];

  const makeView = () => ({
    items: currentItems,
    standbySessions: [
      {
        source: "beta" as Harness,
        conversationId: "conv-standby-1",
        state: "waiting" as const,
        startedAt: "2026-12-27T04:00:00.000Z",
        updatedAt: "2026-12-27T04:04:00.000Z",
        expiresAt: "2026-12-27T04:10:00.000Z",
      },
    ],
    cli: { alpha: true, beta: true },
  });
  sources.state.mailboxView = makeView();

  env.setFetchHandler((url, method) => {
    if (url === "/api/sources") {
      return { sources: sources.state.plugins };
    }
    if (url === "/api/mailbox" && method === "GET") {
      return makeView();
    }
    if (url === "/api/mailbox/clear-history" && method === "POST") {
      const before = currentItems.length;
      currentItems = currentItems.filter(
        (m) => m.status !== "delivered" && m.status !== "cancelled",
      );
      return {
        ok: true,
        removedCount: before - currentItems.length,
        items: currentItems,
      };
    }
    return undefined;
  });

  const router = makeTestRouter();
  wrapper = mount(QueueDialog, {
    global: { plugins: [router] },
    props: { open: false },
  });
  await wrapper.setProps({ open: true });
  await flushPromises();

  const bodyText = () => wrapper!.text();

  // 1. 分组标题前缀去重：Alpha CLI + targetTitle="Alpha CLI 01a2f222" 必须折叠为 "Alpha CLI / 01a2f222"，严禁出现 "Alpha CLI / Alpha CLI 01a2f222"
  assert.ok(bodyText().includes("Alpha CLI / 01a2f222"), `分组标题未生效，实际文本: ${bodyText().slice(0, 220)}`);
  assert.equal(
    bodyText().includes("Alpha CLI / Alpha CLI 01a2f222"),
    false,
    "分组标题严禁重复数据源前缀",
  );

  // 2. 实际渲染 DOM 顺序必须将阻塞源头（needs_review）排在被阻塞的 queued 项上方，且阻塞期不渲染「合并发送」
  const renderedCards = wrapper.findAll(".pending-mail-card");
  assert.equal(renderedCards.length, 3);
  assert.ok(renderedCards[0].text().includes("阻塞队头的超时任务"));
  assert.ok(renderedCards[1].text().includes("1. 第一条被阻塞的补充说明"));
  assert.ok(renderedCards[2].text().includes("2. 第二条被阻塞的补充说明"));
  assert.equal(bodyText().includes("合并发送"), false, "上方存在 needs_review 阻塞项时严禁开放合并发送");

  // 3. 切换到「历史记录 (2)」标签页 -> 点击「清空历史记录」弹出 confirm 确认弹窗 -> 确认后仅清理终态历史且保留进行中任务
  const historyTabBtn = wrapper
    .findAll("button")
    .find((b) => b.text().includes("历史记录 (2)"));
  assert.ok(historyTabBtn);
  await historyTabBtn.trigger("click");
  await flushPromises();
  await nextTick();

  const clearBtn = wrapper
    .findAll("button")
    .find((b) => b.text().trim() === "清空历史记录");
  assert.ok(clearBtn, "历史记录非空时必须渲染『清空历史记录』入口");
  await clearBtn.trigger("click");
  await nextTick();

  assert.ok(
    bodyText().includes("确定清空全部 2 条已完成与已取消的历史记录吗？"),
    "点击清空历史记录必须先弹出二次确认框",
  );
  const confirmClearBtn = wrapper
    .findAll("button")
    .find((b) => b.text().trim() === "确认清空");
  assert.ok(confirmClearBtn);
  await confirmClearBtn.trigger("click");
  await flushPromises();
  await nextTick();

  assert.ok(
    env.fetchCalls.some((c) => c.url === "/api/mailbox/clear-history" && c.method === "POST"),
  );
  assert.ok(bodyText().includes("历史记录 (0)"));
  assert.ok(bodyText().includes("进行中 (4)"), "清空历史记录严禁误删进行中的 3 条任务与 1 个待命会话");
});

test("前端运行时契约 5：useReaderCollaboration 状态优先级与阅读页底栏/流尾唯一『停止运行』互斥契约", async (t) => {
  const env = setupDomTestEnv();
  const sources = resetSourcesStore();
  let bottomWrapper: ReturnType<typeof mount> | null = null;
  t.after(() => {
    bottomWrapper?.unmount();
    env.cleanup();
  });

  const detailRef = ref<ConversationDetail | null>({
    id: "conv-alpha-001",
    source: "alpha",
    filename: "conv-alpha-001.jsonl",
    title: "阅读页运行时契约会话",
    model: "alpha-pro",
    modelLabel: "Alpha Pro",
    sizeBytes: 512,
    cwd: "/workspace/demo",
    clientChannel: "cli",
    startedAt: "2026-12-27T04:00:00.000Z",
    updatedAt: "2026-12-27T04:05:00.000Z",
    preview: "第一轮提问",
    hasSystemInstruction: false,
    searchEnabled: false,
    activityState: "idle",
    environmentInfo: [],
    systemInstruction: "",
    citations: [],
    pendingInputs: [],
    stats: {
      turnCount: 1,
      userMessageCount: 1,
      modelMessageCount: 1,
      thoughtCount: 0,
      groundingCount: 0,
      attachmentCount: 0,
      toolCallCount: 0,
      userTokens: 20,
      modelTokens: 40,
      thoughtTokens: 0,
      totalTokens: 60,
      charCount: 10,
    },
    meta: { starred: false, tags: [], note: "" },
    messages: [
      { id: "u1", turnNumber: 1, role: "user", text: "第一轮提问", createTime: "2026-12-27T04:00:00.000Z" },
      { id: "a1", turnNumber: 1, role: "model", text: "第一轮回答", createTime: "2026-12-27T04:01:00.000Z" },
    ],
  });
  env.setFetchHandler((url) => {
    if (url === "/api/sources") {
      return { sources: sources.state.plugins };
    }
    if (url.startsWith("/api/mailbox")) {
      return sources.state.mailboxView;
    }
    return undefined;
  });

  const composerOpen = ref(false);
  const inlineStopBox = ref<{ top: number; bottom: number; width: number; height: number } | null>(null);
  const viewportBox = { top: 56, bottom: 720 };
  const dockBox = { top: 660, bottom: 720 };
  const stopEvents: string[] = [];
  let collabApi!: ReturnType<typeof useReaderCollaboration>;

  const CombinedReaderBottom = defineComponent({
    setup() {
      collabApi = useReaderCollaboration({
        detail: detailRef,
        composerOpen,
        sourceId: computed(() => "alpha"),
        conversationId: computed(() => "conv-alpha-001"),
        isLocalAssistant: computed(() => true),
        hiddenLaterCount: computed(() => 0),
        isScrolledNearTail: () => Boolean(inlineStopBox.value),
        onLivePatch: async () => {},
      });
      return () => {
        const inlineUnobstructed = isInlineStopUnobstructed(inlineStopBox.value, viewportBox, dockBox);
        return h("div", { class: "reader-bottom-harness", "data-status": collabApi.statusLabel.value }, [
          inlineStopBox.value
            ? h(ReaderStreamTailTasks, {
                items: collabApi.tailPendingItems.value,
                totalTurns: 1,
                canCliRunNow: true,
                busy: false,
                externalOpenAction: null,
                isTailItemRunning: collabApi.isTailItemRunning,
                tailHintFor: collabApi.tailHintFor,
                onRequestStop: (item: ContextMail) => stopEvents.push(`tail:${item.id}`),
              })
            : null,
          h(ReaderFloatingDock, {
            tocOpen: false,
            viewMenuOpen: false,
            userTurns: [{ id: "u1", turnNumber: 1, summary: "第一轮提问" }],
            activeTurn: 1,
            totalTurns: 1,
            hasToolCalls: false,
            hasThoughts: false,
            allToolsOpen: false,
            allThoughtsOpen: false,
            canScrollVertically: true,
            isAtTop: !inlineUnobstructed,
            hasUpdates: false,
            isLocalAssistant: true,
            canCreateAny: true,
            manualRefreshing: false,
            isDockHidden: false,
            composerOpen: false,
            tailPendingCount: collabApi.tailPendingItems.value.length,
            hasRunningTask: collabApi.isConversationRunning.value,
            canStopRunningTask:
              collabApi.isConversationRunning.value &&
              !inlineUnobstructed,
            onStopRunningTask: () => stopEvents.push("dock:tail-run"),
          }),
        ]);
      };
    },
  });

  bottomWrapper = mount(CombinedReaderBottom);
  await flushPromises();

  assert.equal(collabApi.statusLabel.value, "空闲");

  // 待命接收中
  const standbyIso = new Date().toISOString();
  const activeStandbyList = [
    {
      source: "alpha" as Harness,
      conversationId: "conv-alpha-001",
      state: "waiting" as const,
      startedAt: standbyIso,
      updatedAt: standbyIso,
      expiresAt: standbyIso,
    },
  ];
  sources.state.mailboxView = {
    items: [],
    standbySessions: activeStandbyList,
    cli: { alpha: true },
  };
  await nextTick();
  assert.equal(collabApi.statusLabel.value, "待命接收中");

  // 达到联动轮次上限优先于待命提示
  const pausedHopItem = makeMail({
    id: "tail-hop",
    status: "paused_hop_limit",
    hopCount: 3,
    maxHops: 3,
  });
  sources.state.mailboxView = {
    items: [pausedHopItem],
    standbySessions: activeStandbyList,
    cli: { alpha: true },
  };
  await nextTick();
  assert.equal(collabApi.statusLabel.value, "已达联动上限");

  // 后台正在运行优先于其余排队态，且排在 tailPendingItems 首位
  const runningItem = makeMail({
    id: "tail-run",
    status: "running",
    executionPhase: "running_turn",
    canAbort: true,
    targetProgress: { activityState: "writing", toolCallCount: 6 },
    content: "正在后台执行的第二轮追问",
  });
  sources.state.mailboxView = {
    items: [pausedHopItem, runningItem],
    standbySessions: [],
    cli: { alpha: true },
  };
  await nextTick();
  assert.equal(collabApi.statusLabel.value, "后台思考生成中");
  assert.equal(collabApi.tailPendingItems.value[0].id, "tail-run");

  // 2a. 远离底部（inlineStopBox = null）：流尾卡片不在视口内，停靠底栏提供唯一「停止运行」+「排队继续提问」
  const stopButtonsAtTop = bottomWrapper
    .findAll("button")
    .filter((b) => b.text().trim() === "停止运行");
  assert.equal(stopButtonsAtTop.length, 1, "远离流尾时底栏必须提供唯一『停止运行』入口");
  assert.ok(bottomWrapper.get(".reader-composer-trigger").text().includes("排队继续提问"));
  await stopButtonsAtTop[0].trigger("click");
  assert.deepEqual(stopEvents, ["dock:tail-run"]);

  // 2b. 流尾卡片已渲染但被悬浮底栏遮挡（短页面或折叠工具块场景）：底栏『停止运行』绝不消失
  inlineStopBox.value = { top: 652, bottom: 684, width: 64, height: 32 };
  await nextTick();
  const dockStopWhenOccluded = bottomWrapper
    .findAll(".reader-dock-continuation button")
    .filter((b) => b.text().trim() === "停止运行");
  assert.equal(dockStopWhenOccluded.length, 1, "末尾停止按钮被底栏遮挡时，底栏必须继续保留『停止运行』");

  // 2c. 滚动到底部且末尾运行卡片停止按钮完整露出于底栏上方：底栏自动隐去重复的「停止运行」，保持全屏唯一无遮挡停止入口
  inlineStopBox.value = { top: 580, bottom: 612, width: 64, height: 32 };
  await nextTick();
  const stopButtonsAtBottom = bottomWrapper
    .findAll("button")
    .filter((b) => b.text().trim() === "停止运行");
  assert.equal(
    stopButtonsAtBottom.length,
    1,
    "落底显示流尾运行卡片时，底栏必须消隐重复的『停止运行』，保持全屏唯一停止入口",
  );
  assert.ok(
    bottomWrapper.text().includes("重置本轮继续等待"),
    "同会话已有兄弟任务正在执行时，流尾 paused_hop_limit 卡片应诚实显示『重置本轮继续等待』",
  );
  assert.ok(
    bottomWrapper.get(".reader-composer-trigger").text().includes("排队继续提问"),
    "后台任务运行期间即便落底消隐底栏停止按钮，主触发器文案仍须保持『排队继续提问』",
  );
  await stopButtonsAtBottom[0].trigger("click");
  assert.deepEqual(stopEvents, ["dock:tail-run", "tail:tail-run"]);
  await flushPromises();

  // 2c. 兄弟运行任务结束后，流尾 paused_hop_limit 卡片立即晋升为「重置本轮并立即运行」
  sources.state.mailboxView = {
    items: [pausedHopItem],
    standbySessions: [],
    cli: { alpha: true },
  };
  await flushPromises();
  await nextTick();
  assert.ok(
    bottomWrapper.text().includes("重置本轮并立即运行"),
    `无运行中任务抢锁时，流尾 paused_hop_limit 卡片必须直接提供『重置本轮并立即运行』，实际: ${bottomWrapper.text()}`,
  );
});
