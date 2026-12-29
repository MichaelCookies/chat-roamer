import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { defineComponent, h, nextTick, ref } from "vue";
import { mount } from "@vue/test-utils";
import type { ContextMail, Harness, MailReference, SourcePluginSummary } from "../../shared/types";
import { useSourcesStore } from "../../src/stores/sources";
import PendingMailCard from "../../src/components/PendingMailCard.vue";
import ReaderComposerPopover from "../../src/components/reader/ReaderComposerPopover.vue";
import ReaderFloatingDock from "../../src/components/reader/ReaderFloatingDock.vue";
import ReaderStreamTailTasks from "../../src/components/reader/ReaderStreamTailTasks.vue";
import { isInlineStopUnobstructed, type ViewportBox } from "../../src/lib/reader-stop-handoff";

const ROOT = process.cwd();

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
        wakeableChannels: ["cli"],
      },
    },
    {
      id: "beta",
      name: "Beta IDE",
      title: "Beta IDE",
      description: "Beta 桌面助手",
      icon: "<svg></svg>",
      enabled: true,
      rootDir: "/tmp/beta",
      defaultDirHint: "~/.beta",
      dirExists: true,
      capabilities: {
        supportsCollaboration: true,
        supportsCreateConversation: true,
        wakeableChannels: [],
      },
    },
  ];
}

function makeRunningMail(overrides: Partial<ContextMail> = {}): ContextMail {
  return {
    id: "mail-collab-run-1",
    createdAt: "2026-12-27T09:29:00.000Z",
    expiresAt: "2026-12-28T09:29:00.000Z",
    status: "running",
    executionPhase: "running_turn",
    canAbort: true,
    origin: "mcp",
    originLabel: "Beta IDE",
    chainId: "chain-collab-1",
    targetSource: "alpha" as Harness,
    targetConversationId: "conv-alpha-1",
    targetModel: "alpha-6.3-pro",
    targetEffort: "xhigh",
    deliveryMode: "wake_on_stop",
    hopCount: 1,
    maxHops: 4,
    targetProgress: {
      activityState: "writing",
      toolCallCount: 4,
    },
    content: "继续上次架构审查（仅做工程方案讨论，不要修改或创建任何文件）。\n一、上次审查后的决策同步",
    ...overrides,
  };
}

after(async () => {
  await closeSharedDomWindow();
});

test("P1 运行时契约：ReaderComposerPopover 跨助手协作面板清退重复引用入口、角标不误算草稿参考、有任务时置顶展示且四态待命栏诚实联动", async (t) => {
  const env = setupDomTestEnv();
  const sources = useSourcesStore();
  sources.state.plugins = makePlugins();

  let wrapper: ReturnType<typeof mount> | null = null;
  t.after(() => {
    wrapper?.unmount();
    env.cleanup();
  });

  const runningItem = makeRunningMail();
  const draftRefs: MailReference[] = [
    { source: "beta" as Harness, conversationId: "ref-1", title: "参考一", turns: [1] },
    { source: "beta" as Harness, conversationId: "ref-2", title: "参考二", turns: [2] },
  ];
  let stopStandbyClicks = 0;

  const baseProps = {
    open: true,
    sourceId: "alpha",
    title: "架构讨论会话",
    isLocalAssistant: true,
    canCreateAny: true,
    isCurrentStandby: false,
    hasQueuedStandby: false,
    clientConnected: true,
    supportsDirectWake: true,
    canCliRunNow: true,
    canSelectModel: false,
    modelId: "",
    planner: "",
    effort: "",
    serviceTier: "",
    composerInput: "",
    composerRefs: draftRefs,
    composerBusy: false,
    composerError: "",
    composerNotice: "",
    tailPendingItems: [runningItem],
    visibleTailPendingItems: [runningItem],
    hiddenTailPendingCount: 0,
    activeSendOption: { mode: "auto" as const, label: "本轮后自动发送", note: "", disabled: false },
    isTailItemRunning: (m: ContextMail) => m.id === runningItem.id,
    tailHintFor: () => "运行中",
    onStopStandby: () => {
      stopStandbyClicks += 1;
    },
  };

  wrapper = mount(ReaderComposerPopover, { props: baseProps });
  await nextTick();

  // 1. Tab 角标严禁把直接对话的草稿参考 composerRefs (2 条) 算进跨助手协作角标：当前只有 1 条运行任务，必须显示 (1)
  const collabTabBtn = wrapper
    .findAll('[role="tab"]')
    .find((b) => b.text().includes("跨助手协作"));
  assert.ok(collabTabBtn, "必须渲染跨助手协作切换标签");
  assert.equal(
    collabTabBtn.text().trim(),
    "跨助手协作 (1)",
    `跨助手协作角标不得把草稿参考算入其中，期望 "跨助手协作 (1)"，实际 "${collabTabBtn.text().trim()}"`,
  );

  await collabTabBtn.trigger("click");
  await nextTick();

  // 2. 清退冗余双入口：严禁在协作页重复出现「引用其他对话上下文」大卡片或「引用本文新建对话」按钮
  assert.equal(wrapper.text().includes("引用其他对话上下文"), false, "协作面板必须清退冗余的『引用其他对话上下文』大卡片");
  assert.equal(wrapper.text().includes("引用本文新建对话"), false, "协作面板不得重复挂载底栏已有的『引用本文新建对话』入口");

  // 3. 有活跃任务时，「当前会话任务 (1)」必须在 DOM 顺序上置顶于待命状态栏之前，且待命栏诚实显示「单次跨助手任务执行中」
  const queueBlock = wrapper.get(".reader-collab-queue-block");
  const statusStrip = wrapper.get("[data-collab-standby-strip]");
  const posMask = queueBlock.element.compareDocumentPosition(statusStrip.element);
  assert.ok(
    Boolean(posMask & 4 /* DOCUMENT_POSITION_FOLLOWING */),
    "存在活跃协作任务时，『当前会话任务』必须置顶排在待命状态栏上方",
  );
  assert.ok(
    statusStrip.text().includes("单次跨助手任务执行中"),
    `有外部任务运行且未开常驻待命时，状态栏须明确提示单次任务执行态而非空白冷启动文案，实际: ${statusStrip.text()}`,
  );

  // 4. 常驻待命中 + 队列含 standby 邮件时：角标不重复 +1，状态栏显示「正在原地待命接收中」与「结束待命」
  const standbyMail = makeRunningMail({
    id: "mail-standby-seed",
    status: "queued",
    collabKind: "standby",
  });
  await wrapper.setProps({
    isCurrentStandby: true,
    hasQueuedStandby: true,
    tailPendingItems: [standbyMail],
    visibleTailPendingItems: [],
  });
  await nextTick();
  assert.equal(
    collabTabBtn.text().trim(),
    "跨助手协作 (1)",
    "isCurrentStandby 与队列内 standby 种子并存时不得重复计为 (2)",
  );
  assert.ok(wrapper.get("[data-collab-standby-strip]").text().includes("正在原地待命接收中"));
  const stopStandbyBtn = wrapper
    .findAll("button")
    .find((b) => b.text().trim() === "结束待命");
  assert.ok(stopStandbyBtn, "常驻待命态必须直接提供『结束待命』动作");
  await stopStandbyBtn.trigger("click");
  assert.equal(stopStandbyClicks, 1);

  // 5. 已下发口令待认领中间态（!isCurrentStandby && hasQueuedStandby）
  await wrapper.setProps({
    isCurrentStandby: false,
    hasQueuedStandby: true,
    tailPendingItems: [standbyMail],
    visibleTailPendingItems: [],
  });
  await nextTick();
  assert.ok(wrapper.get("[data-collab-standby-strip]").text().includes("已下发自动待命口令"));
  const cancelStandbyBtn = wrapper
    .findAll("button")
    .find((b) => b.text().trim() === "取消");
  assert.ok(cancelStandbyBtn, "待认领中间态必须提供『取消』动作");
  await cancelStandbyBtn.trigger("click");
  assert.equal(stopStandbyClicks, 2);

  // 6. 原生交接替换空态，不占用进行中计数。不能把其他来源的同名会话，或更早的结果，当作上次投递。
  const previous = sources.state.mailboxView;
  t.after(() => { sources.state.mailboxView = previous; });
  const handed = makeRunningMail({ status: "delivered", executionPhase: "native_queued", deliveredBy: "native_queue", canAbort: false });
  const other = { ...handed, id: "other", targetSource: "beta" };
  sources.state.mailboxView = { items: [other, handed], cli: {} };
  await wrapper.setProps({ conversationId: handed.targetConversationId, hasQueuedStandby: false, tailPendingItems: [], visibleTailPendingItems: [] });
  assert.ok(wrapper.get(".reader-collab-empty-bar").text().includes("上次投递已交给 Alpha CLI"));
  assert.equal(sources.activeCollabCount.value, 0);
  assert.equal(wrapper.find(".reader-collab-queue-block").exists(), false);
  await wrapper.setProps({ conversationId: "not-this-one" });
  assert.ok(!wrapper.text().includes("已交给"));
  sources.state.mailboxView.items.unshift({ ...handed, id: "newer", executionPhase: "runner_finished", deliveredBy: "cli" });
  await wrapper.setProps({ conversationId: handed.targetConversationId });
  assert.ok(!wrapper.text().includes("已交给"));

  const card = mount(PendingMailCard, { props: {
    item: other, scope: "global", running: false, canRunNow: true, busy: false, hintText: "",
  } });
  t.after(() => card.unmount());
  assert.match(card.text(), /已交给 Beta IDE/);
  assert.doesNotMatch(card.text(), /运行结束|撤销|停止运行|重试|立即运行/);

  // 7. 非直唤醒通道 (!supportsDirectWake) 底栏也不得残留第 3 个重复按钮「引用新建」
  await wrapper.setProps({
    supportsDirectWake: false,
    canCliRunNow: false,
    hasQueuedStandby: false,
    tailPendingItems: [],
    visibleTailPendingItems: [],
  });
  await nextTick();
  assert.equal(
    wrapper.text().includes("引用新建"),
    false,
    "!supportsDirectWake 模式不得在输入框工具栏重复塞入『引用新建』按钮",
  );
});

test("P2 运行时契约：ReaderStreamTailTasks 末尾运行卡片右上角仅保留只读徽章，操作按钮组归位至右下角并暴露停止锚点", (t) => {
  const env = setupDomTestEnv();
  const sources = useSourcesStore();
  sources.state.plugins = makePlugins();

  const runningItem = makeRunningMail();
  const wrapper = mount(ReaderStreamTailTasks, {
    props: {
      items: [runningItem],
      totalTurns: 5,
      canCliRunNow: true,
      busy: false,
      externalOpenAction: null,
      isTailItemRunning: () => true,
      tailHintFor: () => "运行中",
    },
  });
  t.after(() => {
    wrapper.unmount();
    env.cleanup();
  });

  const card = wrapper.get(".reader-inline-thinking-card");
  const header = card.get(".chat-turn-head");
  assert.equal(
    header.findAll("button").length,
    0,
    "末尾执行卡顶栏右上角严禁堆放操作按钮，仅保留只读模型/强度徽章",
  );

  const footer = card.get(".reader-inline-thinking-foot");
  assert.ok(footer.get(".reader-inline-thinking-sub").text().includes("后台正在处理"));
  const actions = footer.get(".reader-inline-thinking-actions");
  const btnTexts = actions.findAll("button").map((b) => b.text().trim());
  assert.deepEqual(btnTexts, ["查看指令", "探测对方状态", "停止运行"]);
  assert.equal(
    actions.find('[data-reader-inline-stop="true"]').exists(),
    true,
    "末尾执行卡右下角『停止运行』必须携带 data-reader-inline-stop 锚点供视口遮挡判定",
  );
});

test("P3 运行时与死代码清退契约：ReaderFloatingDock『引用并新建对话』去边框无底纹、全栏仅唯一主按钮，且 ReaderHeaderCard 清退废弃 Props", (t) => {
  const env = setupDomTestEnv();
  const wrapper = mount(ReaderFloatingDock, {
    props: {
      tocOpen: false,
      viewMenuOpen: false,
      userTurns: [{ id: "u1", turnNumber: 1, summary: "首轮" }],
      activeTurn: 1,
      totalTurns: 1,
      hasToolCalls: true,
      hasThoughts: true,
      allToolsOpen: false,
      allThoughtsOpen: false,
      canScrollVertically: true,
      isAtTop: false,
      hasUpdates: false,
      isLocalAssistant: true,
      canCreateAny: true,
      manualRefreshing: false,
      isDockHidden: false,
      composerOpen: false,
      tailPendingCount: 1,
      hasRunningTask: true,
      canStopRunningTask: true,
    },
  });
  t.after(() => {
    wrapper.unmount();
    env.cleanup();
  });

  const quoteBtn = wrapper.get(".reader-dock-quote-btn");
  assert.equal(
    quoteBtn.attributes("data-ui-variant"),
    "text",
    "底栏次要动作『引用并新建对话』必须使用无边框 variant=\"text\"，严禁套描边底纹盒子",
  );
  assert.equal(quoteBtn.classes().includes("ui-btn--tonal"), false);
  assert.equal(quoteBtn.classes().includes("ui-btn--outlined"), false);

  const stopBtn = wrapper
    .findAll(".reader-dock-continuation button")
    .find((b) => b.text().includes("停止运行"));
  assert.ok(stopBtn);
  assert.equal(stopBtn.attributes("data-ui-variant"), "tonal");
  assert.equal(stopBtn.attributes("data-ui-tone"), "danger");

  const primaryCtas = wrapper
    .findAll(".reader-floating-dock button")
    .filter((b) => {
      const v = b.attributes("data-ui-variant");
      return v === "fab" || v === "filled";
    });
  assert.equal(primaryCtas.length, 1, "悬浮底栏全栏只允许存在唯一 1 个高权重实体主按钮");

  const headerCardSrc = fs.readFileSync(
    path.join(ROOT, "src/components/reader/ReaderHeaderCard.vue"),
    "utf8",
  );
  assert.equal(
    headerCardSrc.includes("openCreateFromRef") || headerCardSrc.includes("canCreateAny"),
    false,
    "ReaderHeaderCard.vue 必须清退已废弃的 canCreateAny / openCreateFromRef 残留声明",
  );
});

test("P4 视口几何接力契约：短页面到底、被悬浮底栏遮挡、滚出视口与完整露出四态下屏幕上恒有且仅有 1 个无遮挡『停止运行』", async (t) => {
  const env = setupDomTestEnv();
  const sources = useSourcesStore();
  sources.state.plugins = makePlugins();

  const viewportBox: ViewportBox = { top: 56, bottom: 720 };
  const dockBox: ViewportBox = { top: 660, bottom: 720 };

  // 1. P4 真实故障现场：折叠工具块或短页面到底时，末尾停止按钮落在底栏遮挡区 (650..682 > dockTop - 6 = 654)
  assert.equal(
    isInlineStopUnobstructed({ top: 650, bottom: 682, width: 64, height: 32 }, viewportBox, dockBox),
    false,
    "末尾卡停止按钮被悬浮底栏哪怕遮挡半截时，必须判定为不可见以便底栏接力显示『停止运行』",
  );

  // 2. 距离底部 <= 160px 但卡片尚在视口下方未滚入 (730..762)
  assert.equal(
    isInlineStopUnobstructed({ top: 730, bottom: 762, width: 64, height: 32 }, viewportBox, dockBox),
    false,
  );

  // 3. 尚未渲染或零尺寸隐藏态
  assert.equal(isInlineStopUnobstructed(null, viewportBox, dockBox), false);
  assert.equal(
    isInlineStopUnobstructed({ top: 400, bottom: 400, width: 0, height: 0 }, viewportBox, dockBox),
    false,
  );

  // 4. 末尾卡停止按钮完整露出于视口内且位于悬浮底栏上方安全区 (590..622 <= 654)
  assert.equal(
    isInlineStopUnobstructed({ top: 590, bottom: 622, width: 64, height: 32 }, viewportBox, dockBox),
    true,
    "末尾卡停止按钮完整露出在悬浮底栏上方时，判定为可见以便底栏消隐重复按钮",
  );

  // 5. 组件级联动挂载验证：任何布局态下「用户可无遮挡点击的停止按钮」恒等于 1
  const runningItem = makeRunningMail();
  const stopRectRef = ref<{ top: number; bottom: number; width: number; height: number }>({
    top: 655,
    bottom: 687,
    width: 68,
    height: 32,
  });
  const popoverOpenRef = ref(false);

  const HandoffHarness = defineComponent({
    setup() {
      return () => {
        const inlineVisible = isInlineStopUnobstructed(stopRectRef.value, viewportBox, dockBox);
        return h("div", [
          h(ReaderStreamTailTasks, {
            items: [runningItem],
            totalTurns: 2,
            canCliRunNow: true,
            busy: false,
            externalOpenAction: null,
            isTailItemRunning: () => true,
            tailHintFor: () => "运行中",
          }),
          h(ReaderFloatingDock, {
            tocOpen: false,
            viewMenuOpen: false,
            userTurns: [{ id: "u1", turnNumber: 1, summary: "提问" }],
            activeTurn: 1,
            totalTurns: 2,
            hasToolCalls: false,
            hasThoughts: false,
            allToolsOpen: false,
            allThoughtsOpen: false,
            canScrollVertically: false,
            isAtTop: true,
            hasUpdates: false,
            isLocalAssistant: true,
            canCreateAny: true,
            manualRefreshing: false,
            isDockHidden: false,
            composerOpen: popoverOpenRef.value,
            tailPendingCount: 1,
            hasRunningTask: true,
            canStopRunningTask: !popoverOpenRef.value && !inlineVisible,
          }),
        ]);
      };
    },
  });

  const wrapper = mount(HandoffHarness);
  t.after(() => {
    wrapper.unmount();
    env.cleanup();
  });

  // 态 A：短页面不可滚动且末尾卡停止按钮被底栏遮挡 -> 底栏必须展示「停止运行」（无遮挡可用数 === 1）
  const dockStopInOccluded = wrapper
    .findAll(".reader-dock-continuation button")
    .filter((b) => b.text().includes("停止运行"));
  assert.equal(dockStopInOccluded.length, 1, "短页面或被底栏遮挡时，底栏『停止运行』绝不能消失");

  // 态 A2：当续聊/跨助手协作面板展开时（面板内已带停止入口），底栏同步隐去重复『停止运行』避免上下双停止按钮
  popoverOpenRef.value = true;
  await nextTick();
  assert.equal(
    wrapper.findAll(".reader-dock-continuation button").filter((b) => b.text().includes("停止运行")).length,
    0,
    "续聊面板展开期间底栏须消隐重复『停止运行』",
  );
  popoverOpenRef.value = false;
  await nextTick();

  // 态 B：末尾卡停止按钮完整露出于底栏上方 -> 底栏收起重复停止按钮，仅保留末尾卡右下角唯一停止按钮
  stopRectRef.value = { top: 580, bottom: 612, width: 68, height: 32 };
  await nextTick();
  const dockStopInClear = wrapper
    .findAll(".reader-dock-continuation button")
    .filter((b) => b.text().includes("停止运行"));
  assert.equal(dockStopInClear.length, 0);
  const inlineStopInClear = wrapper.findAll('[data-reader-inline-stop="true"]');
  assert.equal(inlineStopInClear.length, 1);
});
