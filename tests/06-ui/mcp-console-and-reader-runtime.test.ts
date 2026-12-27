import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { flushPromises, mount } from "@vue/test-utils";
import type {
  ConversationDetail,
  McpConfig,
  McpStatusResponse,
  McpToolName,
  SourcePluginSummary,
} from "../../shared/types";
import { useSourcesStore } from "../../src/stores/sources";
import { useHeaderContext } from "../../src/stores/header-context";
import { useReaderExport } from "../../src/composables/useReaderExport";
import McpConsoleDialog from "../../src/components/McpConsoleDialog.vue";
import AppHeader from "../../src/components/AppHeader.vue";
import ReaderHeaderCard from "../../src/components/reader/ReaderHeaderCard.vue";
import ReaderTurnOutline from "../../src/components/reader/ReaderTurnOutline.vue";
import ModelConfigPicker from "../../src/components/collab/ModelConfigPicker.vue";

const ALL_SEVEN_ROAMER_TOOLS: McpToolName[] = [
  "roamer_sources",
  "roamer_search",
  "roamer_read",
  "roamer_ask",
  "roamer_task",
  "roamer_standby",
  "roamer_rename",
];

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "home", component: { template: "<div />" } },
      { path: "/source/:sourceId", name: "overview", component: { template: "<div />" } },
      { path: "/read/:sourceId/:id", name: "reader", component: { template: "<div />" } },
    ],
  });
}

function makePlugins(): SourcePluginSummary[] {
  return [
    {
      id: "alpha",
      name: "Alpha CLI",
      title: "Alpha CLI",
      description: "Alpha 本地助手",
      icon: "<svg></svg>",
      enabled: true,
      rootDir: "/tmp/alpha",
      defaultDirHint: "~/.alpha",
      dirExists: true,
      capabilities: {
        supportsCollaboration: true,
        supportsCreateConversation: true,
        supportsModelSelection: true,
        supportsConversationRename: true,
        wakeableChannels: ["cli"],
      },
    },
    {
      id: "gamma",
      name: "Gamma Static",
      title: "Gamma Static",
      description: "静态归档来源",
      icon: "<svg></svg>",
      enabled: true,
      rootDir: "/tmp/gamma",
      defaultDirHint: "~/.gamma",
      dirExists: true,
      capabilities: {},
    },
  ];
}

after(async () => {
  await closeSharedDomWindow();
});

test("前端运行时契约 6：McpConsoleDialog 渲染 7 张 roamer_* 工具权限卡、C5 超时配置与零原生复选框，点击工具卡实时提交 PATCH", async (t) => {
  const env = setupDomTestEnv();
  const sources = useSourcesStore();
  sources.state.plugins = makePlugins();
  sources.state.clientConnections = {
    activePort: 18290,
    preferredPort: 18290,
    clients: {} as never,
  };

  let liveConfig: McpConfig = {
    enabled: true,
    exposedSources: ["alpha", "gamma"],
    enabledTools: [...ALL_SEVEN_ROAMER_TOOLS],
    allowInjection: true,
    allowAutoWake: true,
    defaultSendMode: "auto",
    defaultMaxHops: 4,
    preferredPort: 18290,
    cliIdleTimeoutMin: 30,
    cliHardTimeoutMin: 180,
    privacy: { allowArchived: true, allowInternal: false, allowThoughts: false },
  };

  const buildStatus = (): McpStatusResponse => ({
    config: liveConfig,
    endpoint: "http://127.0.0.1:18290/mcp",
    sseEndpoint: "http://127.0.0.1:18290/mcp/sse",
    capabilitiesEndpoint: "http://127.0.0.1:18290/api/mcp/capabilities",
    stdioCommand: "node",
    stdioArgs: ["mcp-bridge.mjs"],
    stdioEnv: {},
    stdioEntryPath: "/tmp/mcp-bridge.mjs",
    protocolVersions: ["2025-11-25"],
    availableSources: sources.state.plugins,
    effectiveSources: sources.state.plugins.map((p) => ({
      id: p.id,
      name: p.name,
      title: p.title,
      dirExists: true,
      capabilities: p.capabilities,
    })),
    availableTools: ALL_SEVEN_ROAMER_TOOLS.map((name) => ({
      name,
      description: `${name} spec`,
    })),
    effectiveTools: ALL_SEVEN_ROAMER_TOOLS.filter((n) => liveConfig.enabledTools.includes(n)).map(
      (name) => ({ name, description: `${name} spec` }),
    ),
    telemetry: {
      activeStreams: 1,
      totalCalls: 2,
      blockedCalls: 0,
      sessions: [],
      recentCalls: [],
    },
  });

  sources.state.mcpStatus = buildStatus();

  env.setFetchHandler((url, method, body) => {
    if (url.startsWith("/api/mcp/status")) return buildStatus();
    if (url === "/api/mcp/config" && method === "PATCH") {
      liveConfig = { ...liveConfig, ...(body as Partial<McpConfig>) };
      return buildStatus();
    }
    if (url.startsWith("/api/clients/status")) return { clients: {} };
    return undefined;
  });

  const router = makeRouter();
  let wrapper: ReturnType<typeof mount> | null = null;
  t.after(() => {
    wrapper?.unmount();
    env.cleanup();
  });

  wrapper = mount(McpConsoleDialog, {
    global: { plugins: [router] },
    props: { open: false },
  });
  await wrapper.setProps({ open: true });
  await flushPromises();

  // 1. 仅开/关语义保留 UiSwitch，来源选择与工具权限卡片严禁使用原生 checkbox 排阵
  assert.equal(
    wrapper
      .findAll("input")
      .filter((i) => i.attributes("type") === "checkbox" && i.attributes("role") !== "switch")
      .length,
    0,
    "MCP 面板除开/关 Switch 外严禁渲染成排原生 checkbox",
  );
  assert.ok(wrapper.text().includes("Alpha CLI"));
  assert.ok(wrapper.text().includes("Gamma Static"));

  // 2. 展开「高级设置」：完整渲染 7 项 roamer_* 工具权限卡片与 C5 后台超时项，零 archive_* 残留
  const advToggle = wrapper
    .findAll("button")
    .find((b) => b.text().includes("高级设置"));
  assert.ok(advToggle);
  await advToggle.trigger("click");
  await nextTick();

  const fullText = wrapper.text();
  for (const toolName of ALL_SEVEN_ROAMER_TOOLS) {
    assert.ok(fullText.includes(toolName), `高级设置缺少 2.0 工具权限卡片: ${toolName}`);
  }
  assert.equal(fullText.includes("archive_"), false, "界面严禁残留任何旧版 archive_* 工具名");
  assert.ok(fullText.includes("后台无新进展超时"));
  assert.ok(fullText.includes("单次运行总时长上限"));
  assert.ok(fullText.includes("在应用数据目录保存原有配置备份"));

  // 3. 点击 roamer_rename 权限卡：实时发送 PATCH /api/mcp/config 手动减法关闭该工具
  const renameCardBtn = wrapper
    .findAll("button")
    .find((b) => b.text().includes("roamer_rename"));
  assert.ok(renameCardBtn);
  await renameCardBtn.trigger("click");
  await flushPromises();

  const patchCall = env.fetchCalls.find((c) => c.url === "/api/mcp/config" && c.method === "PATCH");
  assert.ok(patchCall, "点击工具权限卡必须触发 PATCH /api/mcp/config");
  const patchedTools = (patchCall.body as { enabledTools?: string[] }).enabledTools ?? [];
  assert.equal(patchedTools.includes("roamer_rename"), false);
  assert.equal(patchedTools.length, 6);
});

test("前端运行时契约 7：阅读页头卡与顶栏导出按钮随滚动状态严格互斥接力（全屏恒唯一触发器）并联动导出菜单", async (t) => {
  const env = setupDomTestEnv();
  const sources = useSourcesStore();
  const headerCtx = useHeaderContext();
  const readerExport = useReaderExport();
  const plugins = makePlugins();
  sources.state.plugins = plugins;

  const detail: ConversationDetail = {
    id: "conv-export-1",
    source: "alpha",
    filename: "conv-export-1.jsonl",
    title: "导出接力运行时验证会话",
    model: "alpha-pro",
    modelLabel: "Alpha Pro",
    sizeBytes: 1024,
    updatedAt: "2026-12-27T05:00:00.000Z",
    preview: "测试内容",
    hasSystemInstruction: false,
    searchEnabled: false,
    environmentInfo: [],
    systemInstruction: "",
    citations: [],
    pendingInputs: [],
    stats: {
      turnCount: 1,
      userMessageCount: 1,
      modelMessageCount: 1,
      thoughtCount: 1,
      groundingCount: 0,
      attachmentCount: 0,
      toolCallCount: 0,
      userTokens: 50,
      modelTokens: 50,
      thoughtTokens: 20,
      totalTokens: 120,
      charCount: 4,
    },
    meta: { starred: false, tags: [], note: "" },
    messages: [
      { id: "u1", turnNumber: 1, role: "user", text: "你好", createTime: "2026-12-27T05:00:00.000Z" },
      {
        id: "m1",
        turnNumber: 1,
        role: "model",
        text: "收到",
        thought: { text: "思考摘要", tokenCount: 20, steps: [] },
        createTime: "2026-12-27T05:00:05.000Z",
      },
    ],
  };

  const router = makeRouter();
  await router.push("/read/alpha/conv-export-1");
  await router.isReady();

  readerExport.syncContext({
    detail,
    sourceId: "alpha",
    activePlugin: plugins[0],
    activeTurn: 1,
    headerScrolledOut: false,
    pdfExporting: false,
    onExportPdf: () => {},
  });
  headerCtx.setReaderHeader({
    title: detail.title,
    titleVisible: false,
  });

  const CombinedShell = defineComponent({
    setup() {
      return () =>
        h("div", [
          h(AppHeader, {
            onOpenSearch: () => {},
            onOpenQueue: () => {},
            onOpenMcp: () => {},
          }),
          h(ReaderHeaderCard, {
            detail,
            sourceId: "alpha",
            activePlugin: plugins[0],
            isLocalAssistant: true,
            canCreateAny: true,
            isConversationRunning: false,
            isCurrentStandby: false,
            hasQueuedStandby: false,
            statusLabel: "空闲",
            composerBusy: false,
          }),
        ]);
    },
  });

  let wrapper: ReturnType<typeof mount> | null = null;
  t.after(() => {
    wrapper?.unmount();
    headerCtx.resetReaderHeader();
    readerExport.resetContext();
    env.cleanup();
  });

  wrapper = mount(CombinedShell, { global: { plugins: [router] } });
  await nextTick();

  const countExportTriggers = () =>
    wrapper!
      .findAll("button")
      .filter((b) => b.attributes("data-export-trigger") === "1").length;

  // 1. 顶部未滚出头卡时：头卡承载导出触发器，顶栏不渲染重复导出按钮（恒为 1）
  assert.equal(countExportTriggers(), 1, "位于页面顶部时全屏只允许存在 1 个导出触发器");
  assert.equal(wrapper.get(".app-header").findAll("button").some((b) => b.attributes("data-export-trigger") === "1"), false);

  // 2. 向下滚出头卡后：头卡消隐导出按钮，顶栏无缝接力浮现导出触发器（恒为 1）
  readerExport.headerScrolledOut.value = true;
  headerCtx.setReaderHeader({ title: detail.title, titleVisible: true });
  await nextTick();
  assert.equal(countExportTriggers(), 1, "滚出头卡后全屏仍只允许存在唯一 1 个导出触发器");
  const topbarExportTrigger = wrapper
    .get(".app-header")
    .findAll("button")
    .find((b) => b.attributes("data-export-trigger") === "1");
  assert.ok(topbarExportTrigger, "滚出头卡后顶栏必须接力显示导出按钮");

  // 3. 点击顶栏导出按钮展开菜单，验证包含导出 PDF (.pdf)、挑选轮次与内容及共享导出选项切换
  await topbarExportTrigger.trigger("click");
  await nextTick();
  assert.ok(wrapper.text().includes("导出 PDF (.pdf)"));
  assert.ok(wrapper.text().includes("选择指定轮次 / 文本导出…"));
  const thoughtOptionBtn = wrapper
    .findAll("button")
    .find((b) => b.text().includes("包含思考过程"));
  assert.ok(thoughtOptionBtn);
  assert.equal(readerExport.sharedExportOptions.includeThoughts, true);
  await thoughtOptionBtn.trigger("click");
  await nextTick();
  assert.equal(readerExport.sharedExportOptions.includeThoughts, false);
});

test("前端运行时契约 8：ReaderTurnOutline 轮次过滤回车跳转与 ModelConfigPicker 同名 ID 去重选型交互", async (t) => {
  const env = setupDomTestEnv();
  let outlineWrapper: ReturnType<typeof mount> | null = null;
  let pickerWrapper: ReturnType<typeof mount> | null = null;
  t.after(() => {
    outlineWrapper?.unmount();
    pickerWrapper?.unmount();
    env.cleanup();
  });

  // 1. ReaderTurnOutline：少于 5 轮时自动隐藏冗余筛选框，满 5 轮及以上展开实时筛选与回车直达轮次
  const jumped: Array<[string, number]> = [];
  outlineWrapper = mount(ReaderTurnOutline, {
    props: {
      userTurns: [
        { id: "msg-1", turnNumber: 1, summary: "排查连接状态机" },
        { id: "msg-2", turnNumber: 2, summary: "升级即开即用 MCP 接口" },
      ],
      activeTurn: 1,
      totalTurns: 2,
      onScrollToTurn: (id: string, turnNumber: number) => {
        jumped.push([id, turnNumber]);
      },
    },
  });
  assert.equal(outlineWrapper.find("input").exists(), false, "少于 5 轮的短对话不应渲染多余大纲筛选框");

  await outlineWrapper.setProps({
    userTurns: [
      { id: "msg-1", turnNumber: 1, summary: "排查连接状态机" },
      { id: "msg-2", turnNumber: 2, summary: "升级即开即用 MCP 接口" },
      { id: "msg-3", turnNumber: 3, summary: "梳理五层单向依赖" },
      { id: "msg-4", turnNumber: 4, summary: "净空历史兼容字段" },
      { id: "msg-12", turnNumber: 12, summary: "收官 6 层测试目录" },
    ],
    totalTurns: 12,
  });

  const input = outlineWrapper.get("input");
  await input.setValue("MCP");
  await nextTick();
  assert.equal(outlineWrapper.findAll("li").length, 1);
  assert.ok(outlineWrapper.text().includes("升级即开即用 MCP 接口"));

  await input.setValue("12");
  await input.trigger("keydown.enter");
  assert.deepEqual(jumped, [["msg-12", 12]]);

  // 2. ModelConfigPicker 运行时加载模型目录、同名原始 ID 不重复回显、点击选型派发 update:modelId
  env.setFetchHandler((url) => {
    if (url.includes("/api/sources/alpha/models")) {
      return {
        catalog: {
          source: "alpha",
          sourceMethod: "cli_live",
          defaultModel: "alpha-5.4",
          updatedAt: "2026-12-27T05:00:00.000Z",
          models: [
            {
              id: "alpha-5.4",
              name: "Alpha 5.4",
              shortName: "5.4",
              supportedEfforts: [
                { value: "medium", label: "中" },
                { value: "high", label: "高" },
              ],
            },
            {
              id: "SameRawName",
              name: "SameRawName",
            },
          ],
        },
        refreshing: false,
      };
    }
    return undefined;
  });

  const pickedModels: string[] = [];
  pickerWrapper = mount(ModelConfigPicker, {
    props: {
      sourceId: "alpha",
      modelId: "alpha-5.4",
      planner: "",
      effort: "high",
      serviceTier: "",
      "onUpdate:modelId": (val: string) => pickedModels.push(val),
    },
  });
  await flushPromises();
  await nextTick();

  const triggerBtns = pickerWrapper.findAll("button");
  assert.ok(triggerBtns.length >= 1);
  await triggerBtns[0].trigger("click");
  await nextTick();

  // 同名原始 ID "SameRawName" 在菜单项内只应渲染一次，不重复回显括号或副标签
  const sameNameItem = pickerWrapper
    .findAll("button")
    .find((b) => b.text().includes("SameRawName"));
  assert.ok(sameNameItem);
  assert.equal(sameNameItem.text().split("SameRawName").length - 1, 1);

  await sameNameItem.trigger("click");
  await nextTick();
  assert.deepEqual(pickedModels, ["SameRawName"]);
});
