<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  watch,
} from "vue";
import { RouterView, useRoute, useRouter } from "vue-router";
import { PRODUCT } from "../shared/product";
import {
  getBuiltinReleaseNotesCard,
  type ReleaseNoteItem,
  type ResolvedReleaseNotesCard,
} from "../shared/release-notes";
import type { MailReference } from "../shared/types";
import type { AppUpdateState } from "../shared/updater";
import AboutDialog from "./components/AboutDialog.vue";
import AppHeader from "./components/AppHeader.vue";
import AppSourceRail from "./components/AppSourceRail.vue";
import AppTeachingTip, { type TeachingTipStep } from "./components/AppTeachingTip.vue";
import AppToastHost from "./components/AppToastHost.vue";
import AppearanceDialog from "./components/AppearanceDialog.vue";
import ClientReloadBanner from "./components/ClientReloadBanner.vue";
import ClosePromptDialog from "./components/ClosePromptDialog.vue";
import CreateConversationDialog from "./components/CreateConversationDialog.vue";
import McpConsoleDialog from "./components/McpConsoleDialog.vue";
import OverlayScrollThumb from "./components/OverlayScrollThumb.vue";
import QueueDialog from "./components/QueueDialog.vue";
import ReaderReferenceSplitPane from "./components/reader/ReaderReferenceSplitPane.vue";
import ReleaseNotesDialog from "./components/ReleaseNotesDialog.vue";
import SearchDialog from "./components/SearchDialog.vue";
import SourcePluginsDialog from "./components/SourcePluginsDialog.vue";
import WorkbenchMasterPane from "./components/workbench/WorkbenchMasterPane.vue";
import { useWorkbenchLayout } from "./composables/useWorkbenchLayout";
import {
  fetchReleaseNotes,
  fetchUserPreferences,
  patchUserPreferences,
} from "./lib/api";
import {
  executeCloseChoice,
  type ActiveTaskConfirmRequest,
  type CloseChoicePayload,
} from "../shared/desktop-close";
import { launchExternalUri } from "./lib/external-open";
import { useSourcesStore } from "./stores/sources";
import { UiBadge, UiCard } from "./components/ui";

export interface CreateConversationDraft {
  sourceId: string;
  cwd?: string;
  prompt?: string;
  references?: MailReference[];
  model?: string;
  effort?: string;
  serviceTier?: string;
}

const UPDATER_BUILT = __ROAMER_HAS_UPDATER__;
const UpdateDialog = __ROAMER_HAS_UPDATER__
  ? defineAsyncComponent(() => import("./components/UpdateDialog.vue"))
  : null;

const sources = useSourcesStore();
const router = useRouter();
const currentRoute = useRoute();
const workbench = useWorkbenchLayout();

type ExclusiveGlobalModal =
  | "about"
  | "update"
  | "releaseNotes"
  | "search"
  | "plugins"
  | "queue"
  | "mcp"
  | "appearance"
  | "createRefill";

const aboutOpen = ref(false);
const updateOpen = ref(false);
const updateBusy = ref(false);
const updateState = ref<AppUpdateState | null>(null);
let unsubscribeUpdateState: (() => void) | null = null;
const releaseNotesOpen = ref(false);
const releaseCard = ref<ResolvedReleaseNotesCard>(
  getBuiltinReleaseNotesCard({
    version: PRODUCT.version,
    productName: PRODUCT.productName,
  }),
);
const searchOpen = ref(false);
const pluginsOpen = ref(false);
const queueOpen = ref(false);
const mcpOpen = ref(false);
const appearanceOpen = ref(false);
const createRefillOpen = ref(false);
const refillDraft = ref<CreateConversationDraft | null>(null);

const closePromptOpen = ref(false);
const closeRunningTasks = ref(0);
let unsubscribeClosePrompt: (() => void) | null = null;
const activeTaskConfirmReq = ref<ActiveTaskConfirmRequest | null>(null);
let unsubscribeActiveTaskConfirm: (() => void) | null = null;

const hasUpgradeNotice = ref(false);
const tourSteps = ref<TeachingTipStep[]>([]);
const tourIndex = ref(0);
const tourPersistOnFinish = ref(false);

const activeTourStep = computed<TeachingTipStep | null>(() => {
  if (isViewportUnsupported.value) return null;
  return tourSteps.value[tourIndex.value] ?? null;
});

const MIN_VIEWPORT_WIDTH = 768;
const MIN_VIEWPORT_HEIGHT = 480;
const viewportWidth = ref(typeof window !== "undefined" ? window.innerWidth : 1440);
const viewportHeight = ref(typeof window !== "undefined" ? window.innerHeight : 900);
const isViewportUnsupported = computed(
  () =>
    viewportWidth.value < MIN_VIEWPORT_WIDTH ||
    viewportHeight.value < MIN_VIEWPORT_HEIGHT,
);

function updateViewport() {
  viewportWidth.value = window.innerWidth;
  viewportHeight.value = window.innerHeight;
}

const activeShellSourceId = computed(() => {
  if (typeof currentRoute.params.sourceId === "string" && currentRoute.params.sourceId) {
    return currentRoute.params.sourceId;
  }
  return sources.preferredSourceId.value;
});
const activeShellPlugin = computed(() =>
  activeShellSourceId.value ? sources.getPlugin(activeShellSourceId.value) : undefined,
);
const isReaderRoute = computed(() => currentRoute.name === "reader");
const canShowMasterToggle = computed(
  () => isReaderRoute.value && Boolean(activeShellPlugin.value?.enabled),
);
const showMasterPane = computed(() =>
  workbench.isMasterPaneOpen(
    activeShellPlugin.value,
    isReaderRoute.value,
    viewportWidth.value,
  ),
);
const showReferenceSplit = computed(
  () =>
    isReaderRoute.value &&
    viewportWidth.value >= 1600 &&
    Boolean(workbench.pinnedReference.value),
);

function openExclusiveModal(target: ExclusiveGlobalModal | null) {
  tourSteps.value = [];
  if (typeof document !== "undefined") {
    for (const dlg of document.querySelectorAll<HTMLDialogElement>("dialog.md3e-dialog[open]")) {
      dlg.classList.add("is-instant-close");
      dlg.close();
    }
  }
  aboutOpen.value = target === "about";
  updateOpen.value = target === "update";
  releaseNotesOpen.value = target === "releaseNotes";
  searchOpen.value = target === "search";
  pluginsOpen.value = target === "plugins";
  queueOpen.value = target === "queue";
  mcpOpen.value = target === "mcp";
  appearanceOpen.value = target === "appearance";
  createRefillOpen.value = target === "createRefill";
}

provide("openPluginsDialog", () => {
  openExclusiveModal("plugins");
});
provide("openQueueDialog", () => {
  openExclusiveModal("queue");
});
provide("openCreateWithDraft", (draft: CreateConversationDraft) => {
  refillDraft.value = draft;
  openExclusiveModal("createRefill");
});

function buildOnboardingSteps(): TeachingTipStep[] {
  const hasPlugins = sources.state.packages.length > 0 || sources.state.plugins.length > 0;
  if (!hasPlugins) {
    return [
      {
        id: "bare-sources",
        anchor: "sources",
        title: "安装对话来源插件",
        body: "从这里打开插件中心，导入本地或 GitHub 上的 AI 助手插件。",
        actionKey: "plugins",
        actionLabel: "打开插件中心",
      },
      {
        id: "bare-settings",
        anchor: "settings",
        title: "主题包与系统设置",
        body: "在此导入主题包，配置关闭窗口行为与本地数据存储目录。",
        actionKey: "settings",
        actionLabel: "打开设置",
      },
      {
        id: "bare-brand",
        anchor: "brand",
        title: "版本动态与引导重看",
        body: "点击左上角应用图标可随时查看版本新功能或重新开始引导。",
      },
    ];
  }

  return [
    {
      id: "tour-sources",
      anchor: "sources",
      title: "切换与管理对话源",
      body: "在此切换不同 AI 助手的历史会话，或打开插件中心管理扩展。",
    },
    {
      id: "tour-search",
      anchor: "search",
      title: "跨助手全文检索",
      body: "按 Ctrl + K 一键搜索所有已启用助手的提问、回复与代码。",
    },
    {
      id: "tour-mcp",
      anchor: "mcp",
      title: "连接本地 AI 客户端",
      body: "将漫游机接入本地编程助手，跨窗口查阅上下文与联动对话。",
    },
    {
      id: "tour-settings",
      anchor: "settings",
      title: "外观、托盘与存储",
      body: "切换主题与配色，设置关闭按钮最小化到托盘或更改数据目录。",
    },
  ];
}

async function markOnboardingSeen() {
  try {
    await patchUserPreferences({
      onboardingCompleted: true,
      lastSeenVersion: PRODUCT.version,
      lastSeenNoticeId: releaseCard.value.noticeId || PRODUCT.version,
    });
  } catch {
    // 忽略离线预览或临时写入失败
  }
}

function finishTour() {
  const shouldPersist = tourPersistOnFinish.value;
  tourSteps.value = [];
  tourIndex.value = 0;
  tourPersistOnFinish.value = false;
  if (shouldPersist) {
    void markOnboardingSeen();
  }
}

function nextTourStep() {
  if (tourIndex.value + 1 < tourSteps.value.length) {
    tourIndex.value += 1;
    return;
  }
  finishTour();
}

function buildVersionFeatureGuideSteps(): TeachingTipStep[] {
  const brandStep: TeachingTipStep = showUpdateEntry.value
    ? {
        id: "feature-updater-compliance",
        anchor: "brand",
        title: "增量自动更新与隐私许可",
        body: "点此进入关于页，可随时检查增量更新、切换预览版，或查阅隐私政策与开源许可。",
        actionKey: "update",
        actionLabel: "检查更新",
      }
    : {
        id: "feature-compliance",
        anchor: "brand",
        title: "隐私政策与开源许可",
        body: "点击应用图标进入关于页，可随时离线查阅本软件的隐私政策与开源组件许可。",
        actionKey: "about",
        actionLabel: "打开关于",
      };

  return [
    brandStep,
    {
      id: "feature-grouped-queue",
      anchor: "queue",
      title: "分组协作队列与智能超时",
      body: "按目标对话归组查看跨助手任务，支持合并多条待发消息一次发出，连续 15 分钟无进展自动暂停。",
      actionKey: "queue",
      actionLabel: "打开队列",
    },
    {
      id: "feature-mcp-sync",
      anchor: "mcp",
      title: "MCP 自检与助手一键重启",
      body: "自动检测已连接编程助手的配置漂移，修复后支持在确认下直接重启对应助手生效。",
      actionKey: "mcp",
      actionLabel: "打开 MCP",
    },
    {
      id: "feature-dual-icons",
      anchor: "settings",
      title: "WinUI 3 与 MD3E 双主题图标",
      body: "在设置中切换 WinUI 3 与 Material You 风格，控件与两套官方图标集各自独立适配。",
      actionKey: "settings",
      actionLabel: "打开设置",
    },
  ];
}

function handleTourAction(actionKey: NonNullable<TeachingTipStep["actionKey"]>) {
  finishTour();
  if (actionKey === "plugins") openExclusiveModal("plugins");
  else if (actionKey === "mcp") openExclusiveModal("mcp");
  else if (actionKey === "settings") openExclusiveModal("appearance");
  else if (actionKey === "queue") openExclusiveModal("queue");
  else if (actionKey === "update") handleOpenUpdateDialog();
  else if (actionKey === "about") openExclusiveModal("about");
}

async function ensureOverviewForTour() {
  if (currentRoute.name === "reader") {
    const preferred = sources.preferredSourceId.value;
    await router.push(preferred ? `/source/${preferred}` : "/");
    await nextTick();
  }
}

async function handleOpenAbout() {
  openExclusiveModal("about");
  if (hasUpgradeNotice.value) {
    hasUpgradeNotice.value = false;
    void markOnboardingSeen();
  }
}

function dismissReleaseNotes() {
  releaseNotesOpen.value = false;
  hasUpgradeNotice.value = false;
  void markOnboardingSeen();
}

async function handleReleaseItemAction(item: ReleaseNoteItem) {
  const act = item.action;
  hasUpgradeNotice.value = false;
  void markOnboardingSeen();
  if (!act) return;
  if (item.isExternalUrl) {
    await launchExternalUri(act);
    return;
  }
  if (act === "open:plugins") openExclusiveModal("plugins");
  else if (act === "open:mcp") openExclusiveModal("mcp");
  else if (act === "open:settings") openExclusiveModal("appearance");
  else if (act === "open:search") openExclusiveModal("search");
  else if (act === "open:queue") openExclusiveModal("queue");
  else if (act === "open:update") handleOpenUpdateDialog(); else if (act === "spotlight:sources") {
    releaseNotesOpen.value = false;
    await startFeatureSpotlight("sources");
  } else if (act === "spotlight:mcp") {
    releaseNotesOpen.value = false;
    await startFeatureSpotlight("mcp");
  } else if (act === "spotlight:settings") {
    releaseNotesOpen.value = false;
    await startFeatureSpotlight("settings");
  }
}

async function startReplayOnboarding() {
  aboutOpen.value = false;
  await ensureOverviewForTour();
  tourPersistOnFinish.value = false;
  tourIndex.value = 0;
  tourSteps.value = buildOnboardingSteps();
}

async function startVersionFeatureGuide() {
  aboutOpen.value = false;
  await ensureOverviewForTour();
  tourPersistOnFinish.value = false;
  tourIndex.value = 0;
  tourSteps.value = buildVersionFeatureGuideSteps();
}

async function startFeatureSpotlight(target: "sources" | "mcp" | "settings") {
  aboutOpen.value = false;
  await ensureOverviewForTour();
  tourPersistOnFinish.value = false;
  tourIndex.value = 0;
  if (target === "mcp") {
    tourSteps.value = [
      {
        id: "spot-mcp",
        anchor: "mcp",
        title: "MCP 客户端连接自检",
        body: "实时检测客户端连接状态与端口漂移，支持一键重新同步配置。",
        actionKey: "mcp",
        actionLabel: "打开 MCP",
      },
    ];
    return;
  }
  if (target === "sources") {
    tourSteps.value = [
      {
        id: "spot-sources",
        anchor: "sources",
        title: "对话来源与插件中心",
        body: "在此切换已启用的助手来源，或打开插件中心安装新插件。",
        actionKey: "plugins",
        actionLabel: "打开插件中心",
      },
    ];
    return;
  }
  tourSteps.value = [
    {
      id: "spot-settings",
      anchor: "settings",
      title: "统一设置入口",
      body: "在此切换主题包与纯色块，管理关闭按钮托盘行为与数据存储目录。",
      actionKey: "settings",
      actionLabel: "打开设置",
    },
  ];
}

async function initOnboardingAndUpgradeState() {
  try {
    await Promise.all([sources.loadStatus(), sources.loadPackages()]);
    const [prefs, fetchedReleaseCard] = await Promise.all([
      fetchUserPreferences(),
      fetchReleaseNotes().catch(() => releaseCard.value),
    ]);
    releaseCard.value = fetchedReleaseCard;

    if (!prefs.onboardingCompleted) {
      await nextTick();
      setTimeout(() => {
        if (
          aboutOpen.value ||
          releaseNotesOpen.value ||
          pluginsOpen.value ||
          appearanceOpen.value ||
          mcpOpen.value
        ) {
          return;
        }
        tourPersistOnFinish.value = true;
        tourIndex.value = 0;
        tourSteps.value = buildOnboardingSteps();
      }, 180);
      return;
    }

    const currentNoticeId = fetchedReleaseCard.noticeId || PRODUCT.version;
    const isVersionUpgrade = prefs.lastSeenVersion !== PRODUCT.version;
    const isRemoteNewNotice =
      !isVersionUpgrade &&
      currentNoticeId !== PRODUCT.version &&
      prefs.lastSeenNoticeId !== currentNoticeId;

    if (isVersionUpgrade || isRemoteNewNotice) {
      if (fetchedReleaseCard.items.length > 0 && fetchedReleaseCard.autoPopup !== false) {
        releaseNotesOpen.value = true;
      } else {
        hasUpgradeNotice.value = true;
      }
    } else if (prefs.lastSeenNoticeId !== currentNoticeId) {
      void markOnboardingSeen();
    }
  } catch {
    // 忽略初始化探测失败
  }
}

function waitForCleanPaint(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fallback = window.setTimeout(finish, 60);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.clearTimeout(fallback);
        finish();
      });
    });
  });
}

const exitDialogMode = computed<"close-window" | "active-task">(() =>
  activeTaskConfirmReq.value ? "active-task" : "close-window",
);
const exitDialogOpen = computed(() =>
  Boolean(activeTaskConfirmReq.value) || closePromptOpen.value,
);
const exitDialogRunningCount = computed(() =>
  activeTaskConfirmReq.value
    ? activeTaskConfirmReq.value.runningTaskCount
    : closeRunningTasks.value,
);

async function handleCloseChoice(payload: CloseChoicePayload) {
  await executeCloseChoice(payload, {
    closeDialog: () => {
      closePromptOpen.value = false;
    },
    afterDomUpdate: () => nextTick(),
    waitCleanPaint: () => waitForCleanPaint(),
    resolveClosePrompt: (choice) => window.archiveDesktop?.resolveClosePrompt?.(choice),
  });
}

async function resolveActiveTaskConfirm(proceed: boolean) {
  const req = activeTaskConfirmReq.value;
  activeTaskConfirmReq.value = null;
  if (req) {
    await window.archiveDesktop?.resolveActiveTaskConfirm?.({
      requestId: req.requestId,
      proceed,
    });
  }
}

function handleExitDialogInspectQueue() {
  queueOpen.value = true;
}

function handleCloseQueueDialog() {
  queueOpen.value = false;
  if (exitDialogOpen.value) {
    void sources.loadMailbox();
  }
}

async function dismissStackedModalsForNavigation() {
  if (activeTaskConfirmReq.value) {
    await resolveActiveTaskConfirm(false);
  }
  if (closePromptOpen.value) {
    await handleCloseChoice({ action: "cancel", remember: false });
  }
  queueOpen.value = false;
  searchOpen.value = false;
  updateOpen.value = false;
  aboutOpen.value = false;
  appearanceOpen.value = false;
  releaseNotesOpen.value = false;
  pluginsOpen.value = false;
  mcpOpen.value = false;
}

watch(
  () => currentRoute.fullPath,
  (nextPath, prevPath) => {
    if (!prevPath || nextPath === prevPath) return;
    if (currentRoute.name === "reader") {
      void dismissStackedModalsForNavigation();
    }
  },
);

function onRefillCreated(payload: { sourceId: string; conversationId?: string; openAfter: boolean }) {
  createRefillOpen.value = false;
  if (payload.openAfter && payload.conversationId) {
    void dismissStackedModalsForNavigation();
    void router.push({
      path: `/read/${encodeURIComponent(payload.sourceId)}/${encodeURIComponent(payload.conversationId)}`,
      query: { creating: "1" },
    });
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (isViewportUnsupported.value) return;
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === "k") {
      event.preventDefault();
      openExclusiveModal(searchOpen.value ? null : "search");
      return;
    }
    if (key === "b" && canShowMasterToggle.value) {
      event.preventDefault();
      workbench.toggleMasterPane(showMasterPane.value);
      return;
    }
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey && /^[1-9]$/.test(event.key)) {
    const idx = Number(event.key) - 1;
    const targetPlugin = sources.enabledPlugins.value[idx];
    if (targetPlugin) {
      event.preventDefault();
      void router.push(`/source/${targetPlugin.id}`);
    }
  }
}

const showUpdateEntry = computed(() =>
  Boolean(UPDATER_BUILT && updateState.value?.enabled),
);

const headerUpdateLabel = computed(() => {
  const st = updateState.value;
  if (!UPDATER_BUILT || !st?.enabled) return "";
  if (st.status === "available") return "有新版本";
  if (st.status === "downloading") {
    const pct = st.progressPercent != null ? Math.round(st.progressPercent) : null;
    return pct !== null ? `更新中 ${pct}%` : "更新中";
  }
  if (st.status === "downloaded") return "重启更新";
  return "";
});

const headerUpdateTone = computed<"primary" | "success">(() =>
  updateState.value?.status === "downloaded" ? "success" : "primary",
);

const headerUpdateTitle = computed(() => {
  const st = updateState.value;
  if (!UPDATER_BUILT || !st?.enabled) return "";
  if (st.status === "available" && st.availableVersion) {
    return `发现新版本 v${st.availableVersion}，点击查看更新`;
  }
  if (st.status === "downloading" && st.availableVersion) {
    return `正在下载 v${st.availableVersion}，点击查看进度`;
  }
  if (st.status === "downloaded" && st.availableVersion) {
    return `v${st.availableVersion} 已准备就绪，点击重启安装`;
  }
  return "软件更新";
});

const aboutUpdateLabel = computed(() => {
  const st = updateState.value;
  if (!UPDATER_BUILT || !st?.enabled) return "检查更新";
  if (st.status === "available") return "发现新版本";
  if (st.status === "downloading") return "查看更新进度";
  if (st.status === "downloaded") return "重启安装更新";
  return "检查更新";
});

async function initDesktopUpdaterState() {
  if (!UPDATER_BUILT || !window.archiveDesktop?.getUpdateState) return;
  try {
    const initial = await window.archiveDesktop.getUpdateState();
    if (initial?.enabled) {
      updateState.value = initial;
    }
  } catch {
    // 忽略桌面更新状态初始化失败
  }
  if (window.archiveDesktop.onUpdateStateChanged) {
    unsubscribeUpdateState = window.archiveDesktop.onUpdateStateChanged((next) => {
      if (next?.enabled) {
        updateState.value = next;
      }
    });
  }
}

async function handleCheckUpdate() {
  if (!UPDATER_BUILT || updateBusy.value || !window.archiveDesktop?.checkForUpdates) return;
  updateBusy.value = true;
  try {
    await window.archiveDesktop.checkForUpdates();
  } finally {
    updateBusy.value = false;
  }
}

async function handleDownloadUpdate() {
  if (!UPDATER_BUILT || updateBusy.value || !window.archiveDesktop?.downloadUpdate) return;
  updateBusy.value = true;
  try {
    await window.archiveDesktop.downloadUpdate();
  } finally {
    updateBusy.value = false;
  }
}

async function handleInstallUpdate() {
  if (!UPDATER_BUILT || updateBusy.value || !window.archiveDesktop?.installUpdateNow) return;
  updateBusy.value = true;
  try {
    await window.archiveDesktop.installUpdateNow();
  } finally {
    updateBusy.value = false;
  }
}

async function handleTogglePrerelease(enabled: boolean) {
  if (!UPDATER_BUILT || updateBusy.value || !window.archiveDesktop?.setReceivePrerelease) return;
  updateBusy.value = true;
  try {
    await window.archiveDesktop.setReceivePrerelease(enabled);
  } finally {
    updateBusy.value = false;
  }
}

function handleOpenUpdateDialog() {
  if (!UPDATER_BUILT || !updateState.value?.enabled) return;
  openExclusiveModal("update");
}

function handleOpenUpdateFromAbout() {
  handleOpenUpdateDialog();
  const st = updateState.value;
  if (st && st.supported && st.status === "idle" && !st.lastCheckedAt) {
    void handleCheckUpdate();
  }
}

onMounted(() => {
  updateViewport();
  void initOnboardingAndUpgradeState();
  if (UPDATER_BUILT) {
    void initDesktopUpdaterState();
  }
  if (window.archiveDesktop?.onCloseRequested) {
    unsubscribeClosePrompt = window.archiveDesktop.onCloseRequested((payload) => {
      tourSteps.value = [];
      closeRunningTasks.value = Math.max(0, Number(payload?.runningTaskCount) || 0);
      closePromptOpen.value = true;
      if (closeRunningTasks.value > 0) {
        void sources.loadMailbox();
      }
    });
  }
  if (window.archiveDesktop?.onActiveTaskConfirmRequested) {
    unsubscribeActiveTaskConfirm = window.archiveDesktop.onActiveTaskConfirmRequested((payload) => {
      tourSteps.value = [];
      closePromptOpen.value = false;
      activeTaskConfirmReq.value = {
        requestId: String(payload?.requestId || ""),
        action: payload?.action || "quit",
        runningTaskCount: Math.max(1, Number(payload?.runningTaskCount) || 1),
      };
      void sources.loadMailbox();
    });
  }
  window.addEventListener("resize", updateViewport);
  window.addEventListener("keydown", onKeyDown);
});

onBeforeUnmount(() => {
  unsubscribeClosePrompt?.();
  unsubscribeClosePrompt = null;
  unsubscribeActiveTaskConfirm?.();
  unsubscribeActiveTaskConfirm = null;
  unsubscribeUpdateState?.();
  unsubscribeUpdateState = null;
  window.removeEventListener("resize", updateViewport);
  window.removeEventListener("keydown", onKeyDown);
});
</script>

<template>
  <div
    class="viewport-guard"
    :class="{ 'is-visible': isViewportUnsupported }"
    role="status"
    aria-live="polite"
  >
    <UiCard shape="xl" class="viewport-guard-card">
      <img
        src="/logo.png"
        alt=""
        width="48"
        height="48"
        class="brand-logo-img brand-logo-img--48"
        aria-hidden="true"
      />
      <h1 class="viewport-guard-title">仅支持桌面与平板视口</h1>
      <p class="viewport-guard-desc">
        会话漫游机面向桌面与平板端设计，当前窗口尺寸过小。请拉宽或最大化窗口后继续浏览。
      </p>
      <div style="display: flex; justify-content: center; gap: 8px; flex-wrap: wrap">
        <UiBadge tone="neutral" shape="soft" tabular>
          当前 {{ viewportWidth }} × {{ viewportHeight }} px
        </UiBadge>
        <UiBadge tone="neutral" shape="soft" tabular>
          要求 ≥ 768 × 480 px
        </UiBadge>
      </div>
    </UiCard>
  </div>

  <div
    v-show="!isViewportUnsupported"
    class="app-shell"
    :class="{
      'has-master-pane': showMasterPane,
      'has-reference-split': showReferenceSplit,
    }"
  >
    <AppSourceRail
      :plugins="sources.enabledPlugins.value"
      :active-source-id="activeShellSourceId"
      :can-toggle-master="canShowMasterToggle"
      :master-open="showMasterPane"
      :has-upgrade-notice="hasUpgradeNotice"
      @open-about="handleOpenAbout"
      @toggle-master="workbench.toggleMasterPane(showMasterPane)"
      @open-plugins="openExclusiveModal('plugins')"
      @open-appearance="openExclusiveModal('appearance')"
    />

    <div class="app-workspace-column">
      <AppHeader
        :update-notice-label="headerUpdateLabel"
        :update-notice-tone="headerUpdateTone"
        :update-notice-title="headerUpdateTitle"
        :on-open-update="showUpdateEntry ? handleOpenUpdateDialog : undefined"
        :on-open-search="() => openExclusiveModal('search')"
        :on-open-queue="() => openExclusiveModal('queue')"
        :on-open-mcp="() => openExclusiveModal('mcp')"
      />

      <div class="app-body-frame">
        <WorkbenchMasterPane
          v-if="showMasterPane && activeShellPlugin"
          :plugin="activeShellPlugin"
          @collapse="workbench.setMasterPaneOpen(false)"
        />

        <main class="app-main">
          <div class="app-container page-main">
            <ClientReloadBanner />

            <RouterView v-slot="{ Component, route }">
              <Transition name="md3e-page" appear>
                <KeepAlive include="SourceOverviewPage">
                  <component
                    :is="Component"
                    :key="
                      route.name === 'home' || route.name === 'source-overview'
                        ? 'source-overview'
                        : route.path
                    "
                  />
                </KeepAlive>
              </Transition>
            </RouterView>
          </div>
        </main>

        <ReaderReferenceSplitPane
          v-if="showReferenceSplit && workbench.pinnedReference.value"
          :target="workbench.pinnedReference.value"
          @close="workbench.clearPinnedReference()"
        />
      </div>
    </div>

    <OverlayScrollThumb />
    <AppToastHost />

    <AppTeachingTip
      :step="activeTourStep"
      :step-index="tourIndex"
      :total-steps="tourSteps.length"
      @next="nextTourStep"
      @skip="finishTour"
      @action="handleTourAction"
    />

    <AboutDialog
      :open="aboutOpen"
      :show-update-entry="showUpdateEntry"
      :update-entry-label="aboutUpdateLabel"
      @close="aboutOpen = false"
      @replay-onboarding="startReplayOnboarding"
      @replay-feature-guide="startVersionFeatureGuide"
      @open-update="handleOpenUpdateFromAbout"
    />
    <component
      :is="UpdateDialog"
      v-if="UPDATER_BUILT && UpdateDialog && updateState"
      :open="updateOpen"
      :state="updateState"
      :busy="updateBusy"
      @close="updateOpen = false"
      @check="handleCheckUpdate"
      @download="handleDownloadUpdate"
      @install="handleInstallUpdate"
      @toggle-prerelease="handleTogglePrerelease"
    />
    <ReleaseNotesDialog
      :open="releaseNotesOpen"
      :card="releaseCard"
      @dismiss="dismissReleaseNotes"
      @trigger-action="handleReleaseItemAction"
    />
    <SearchDialog :open="searchOpen" @close="searchOpen = false" />
    <SourcePluginsDialog :open="pluginsOpen" @close="pluginsOpen = false" />
    <QueueDialog :open="queueOpen" @close="handleCloseQueueDialog" />
    <McpConsoleDialog :open="mcpOpen" @close="mcpOpen = false" />
    <AppearanceDialog
      :open="appearanceOpen"
      @close="appearanceOpen = false"
    />
    <ClosePromptDialog
      :open="exitDialogOpen"
      :mode="exitDialogMode"
      :action="activeTaskConfirmReq?.action ?? 'quit'"
      :running-task-count="exitDialogRunningCount"
      @choose="handleCloseChoice"
      @confirm-active-task="resolveActiveTaskConfirm(true)"
      @cancel-active-task="resolveActiveTaskConfirm(false)"
      @inspect-queue="handleExitDialogInspectQueue"
    />
    <CreateConversationDialog
      :open="createRefillOpen"
      :initial-source-id="refillDraft?.sourceId || ''"
      :initial-cwd="refillDraft?.cwd || ''"
      :initial-references="refillDraft?.references || []"
      :initial-prompt="refillDraft?.prompt || ''"
      :initial-model="refillDraft?.model || ''"
      :initial-effort="refillDraft?.effort || ''"
      :initial-service-tier="refillDraft?.serviceTier || ''"
      @close="createRefillOpen = false"
      @created="onRefillCreated"
    />
  </div>
</template>
