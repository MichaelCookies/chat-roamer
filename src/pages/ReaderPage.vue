<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";
import { PRODUCT } from "../../shared/product";
import {
  resolvePluginWorkbench,
  type ContextMail,
  type ConversationDetail,
  type Harness,
  type MailReference,
} from "../../shared/types";
import { UiAlert, UiButton, UiCard, UiEmptyState, UiIcon, UiIconButton } from "../components/ui";
import AutoCollabDialog from "../components/AutoCollabDialog.vue";
import ConversationMessage from "../components/ConversationMessage.vue";
import CreateConversationDialog from "../components/CreateConversationDialog.vue";
import MessagePreviewDialog from "../components/MessagePreviewDialog.vue";
import ReaderComposerPopover from "../components/reader/ReaderComposerPopover.vue";
import ReaderFloatingDock, { type TocTurnItem } from "../components/reader/ReaderFloatingDock.vue";
import ReaderHeaderCard, { type SharedExportContentOptions } from "../components/reader/ReaderHeaderCard.vue";
import ReaderStreamTailTasks from "../components/reader/ReaderStreamTailTasks.vue";
import ReaderTurnOutline from "../components/reader/ReaderTurnOutline.vue";
import SelectiveExportDialog from "../components/reader/SelectiveExportDialog.vue";
import ReferencePickerDialog from "../components/ReferencePickerDialog.vue";
import RenameDialog from "../components/RenameDialog.vue";
import RestartConfirmDialog from "../components/RestartConfirmDialog.vue";
import RunSettingsDialog from "../components/RunSettingsDialog.vue";
import StopTaskConfirmDialog from "../components/StopTaskConfirmDialog.vue";
import { useAppToasts } from "../composables/useAppToasts";
import { useReaderCollaboration } from "../composables/useReaderCollaboration";
import { useReaderSelection, type ReaderExcerpt } from "../composables/useReaderSelection";
import { useReaderExport } from "../composables/useReaderExport";
import { LOAD_STEP, useReaderViewport } from "../composables/useReaderViewport";
import { launchExternalUri, resolveExternalOpenAction } from "../lib/external-open";
import { buildPdfDocumentHtml, printHtmlInHiddenIframe } from "../lib/pdf-document";
import { resolveProgressKey } from "../lib/progress";
import { getAppScrollEl, getAppScrollTop, scrollAppTo } from "../lib/scroll-viewport";
import { useHeaderContext } from "../stores/header-context";
import { useSourcesStore } from "../stores/sources";
import { useTheme } from "../theme/plugin";

const route = useRoute();
const router = useRouter();
const sources = useSourcesStore();
const theme = useTheme();
const headerCtx = useHeaderContext();
const readerExport = useReaderExport();
const { pushToast } = useAppToasts();
const openGlobalQueueDialog = inject<() => void>("openQueueDialog", () => {});

const detail = ref<ConversationDetail | null>(null);
const loading = ref(true);
const creatingWait = ref(false);
const error = ref("");
const composerOpen = ref(false);
const settingsOpen = ref(false);
const autoCollabOpen = ref(false);
const quoteCreateOpen = ref(false);
const createExcerpt = ref<ReaderExcerpt | null>(null);
const refPickerOpen = ref(false);
const renameState = ref<{
  open: boolean;
  kind: "conversation" | "workspace";
  initialValue: string;
  cwd: string;
  saving: boolean;
  error: string;
}>({ open: false, kind: "conversation", initialValue: "", cwd: "", saving: false, error: "" });
const manualRefreshing = ref(false);
const pdfExporting = ref(false);
const forceThoughtExpanded = ref<boolean | null>(null);
const forceToolsExpanded = ref<boolean | null>(null);
const floatingRef = ref<HTMLElement | null>(null);
const composerPopoverRef = ref<InstanceType<typeof ReaderComposerPopover> | null>(null);
const headerCardAnchorRef = ref<HTMLElement | null>(null);
const headerCardScrolledOut = ref(false);

const previewState = ref<{
  open: boolean;
  title: string;
  subtitle: string;
  instructionText: string;
  references: MailReference[];
}>({ open: false, title: "", subtitle: "", instructionText: "", references: [] });

let detailAbortController: AbortController | null = null;
let headerCardObserver: IntersectionObserver | null = null;
let loadSeq = 0;
let unmounted = false;

const sourceId = computed(() =>
  typeof route.params.sourceId === "string" && route.params.sourceId
    ? route.params.sourceId
    : sources.preferredSourceId.value,
);
const conversationId = computed(() => (typeof route.params.id === "string" ? route.params.id : ""));
const activePlugin = computed(() => sources.getPlugin(sourceId.value));
const activeWorkbench = computed(() =>
  resolvePluginWorkbench(activePlugin.value?.workbench),
);
const showRightOutline = computed(
  () =>
    Boolean(detail.value && userTurns.value.length > 0) &&
    activeWorkbench.value.outlinePlacement === "right-rail",
);
const backRoute = computed(() => `/source/${sourceId.value}`);
const isLocalAssistant = computed(() => Boolean(activePlugin.value?.capabilities.supportsCollaboration));
const externalOpenAction = computed(() =>
  isLocalAssistant.value ? resolveExternalOpenAction(activePlugin.value, detail.value) : null,
);
const canCreateAny = computed(() =>
  sources.enabledPlugins.value.some((p) => p.capabilities.supportsCreateConversation),
);
const preferredCreateSource = computed(() =>
  activePlugin.value?.capabilities.supportsCreateConversation
    ? sourceId.value
    : (sources.enabledPlugins.value.find((p) => p.capabilities.supportsCreateConversation)?.id ?? ""),
);
const initialQuoteRefs = computed<MailReference[]>(() => {
  if (!detail.value || createExcerpt.value) return [];
  const turn = Math.max(1, viewport.activeTurn.value || 1);
  const msg = detail.value.messages.find((m) => m.turnNumber === turn);
  const summary = msg?.text?.replace(/\s+/g, " ").trim().slice(0, 240);
  return [
    {
      source: detail.value.source,
      conversationId: detail.value.id,
      title: detail.value.title,
      turns: [turn],
      ...(summary ? { summary } : {}),
    },
  ];
});
const progressKey = computed(() => resolveProgressKey(sourceId.value, conversationId.value));

const userTurns = computed<TocTurnItem[]>(() => {
  if (!detail.value) return [];
  return detail.value.messages
    .filter((m) => m.role === "user")
    .map((m) => {
      const raw = m.text.trim() || m.annotations?.[0]?.comment?.trim() || m.questionReplies?.[0]?.answer?.trim() || "";
      const flat = raw.replace(/\s+/g, " ").trim();
      return {
        id: m.id,
        turnNumber: m.turnNumber,
        summary: (flat ? flat.slice(0, 48) : "") || (m.attachments?.length ? `[附件 ${m.attachments.length} 个]` : `第 ${m.turnNumber} 轮`),
      };
    });
});

const totalTurns = computed(() =>
  Math.max(
    detail.value?.stats.turnCount ?? 0,
    detail.value?.messages.reduce((max, m) => Math.max(max, m.turnNumber), 0) ?? 0,
    userTurns.value.length,
  ),
);

const latestUserMessageText = computed(() => {
  const msgs = detail.value?.messages;
  if (!msgs) return "";
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === "user") return msgs[i].text || "";
  }
  return "";
});

const hasThoughts = computed(() => (detail.value?.stats.thoughtCount ?? 0) > 0);
const allThoughtsOpen = computed(() => forceThoughtExpanded.value === true);
const hasToolCalls = computed(() => (detail.value?.stats.toolCallCount ?? 0) > 0);
const allToolsOpen = computed(() => forceToolsExpanded.value === true);

const viewport = useReaderViewport({
  detail,
  sourceId,
  conversationId,
  progressKey,
  totalTurns,
  composerOpen,
  entryPosition: theme.entryPosition,
  isLocalAssistant,
  getQuery: () => route.query,
});

const { hasSelection, takeSelection } = useReaderSelection(viewport.streamContainerRef);
const collab = useReaderCollaboration({
  detail,
  composerOpen,
  sourceId,
  conversationId,
  isLocalAssistant,
  hiddenLaterCount: viewport.hiddenLaterCount,
  isScrolledNearTail: viewport.isScrolledNearTail,
  onLivePatch: viewport.handleLivePatch,
  onJumpToEnd: () => {
    void viewport.jumpToEnd();
  },
  onSubmitted: async () => {
    await nextTick();
    await viewport.jumpToEnd();
  },
});

const activeRunningTailTask = computed<ContextMail | null>(
  () => collab.tailPendingItems.value.find((it) => collab.isTailItemRunning(it)) ?? null,
);
const stopReaderTaskItem = ref<ContextMail | null>(null);
const stopReaderTaskError = ref("");

function requestStopReaderTask(item: ContextMail) {
  collab.openTailMenuId.value = null;
  stopReaderTaskError.value = "";
  stopReaderTaskItem.value = item;
}

async function confirmStopReaderTask() {
  const target = stopReaderTaskItem.value;
  if (!target || collab.composerBusy.value) return;
  stopReaderTaskError.value = "";
  const ok = await collab.cancelTailItem(target);
  if (ok) {
    stopReaderTaskItem.value = null;
    stopReaderTaskError.value = "";
  } else {
    stopReaderTaskError.value = collab.composerError.value || "停止任务失败";
  }
}

async function openExternalClient() {
  const act = externalOpenAction.value;
  if (!act) return;
  const res = await launchExternalUri(act.url);
  if (!res.ok) {
    pushToast({
      tone: "error",
      title: "无法打开外部客户端",
      detail: res.error || "请确认已安装对应桌面客户端",
    });
  }
}

function handleRefsConfirmed(refs: MailReference[]) {
  collab.composerRefs.value = refs;
  refPickerOpen.value = false;
  composerPopoverRef.value?.switchToDirectAndFocus();
}

function scrollReaderBackToTop() {
  if (viewport.windowStart.value > 0) {
    void viewport.jumpToStart();
  } else {
    scrollAppTo({ top: 0, behavior: "smooth" });
  }
}

function syncReaderHeaderContext() {
  headerCtx.setReaderHeader({
    title: detail.value?.title || "",
    titleVisible: Boolean(detail.value && headerCardScrolledOut.value),
    onScrollTop: scrollReaderBackToTop,
  });
}

function attachHeaderCardObserver() {
  headerCardObserver?.disconnect();
  headerCardObserver = null;
  if (typeof IntersectionObserver === "undefined" || !headerCardAnchorRef.value) return;
  const targetEl =
    headerCardAnchorRef.value.querySelector<HTMLElement>(".reader-title") ??
    headerCardAnchorRef.value;
  headerCardObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      headerCardScrolledOut.value = !entry.isIntersecting && getAppScrollTop() > 16;
      syncReaderHeaderContext();
    },
    {
      root: getAppScrollEl(),
      threshold: 0,
      rootMargin: "-4px 0px 0px 0px",
    },
  );
  headerCardObserver.observe(targetEl);
}

function recheckHeaderCardScrolledOut() {
  const targetEl =
    headerCardAnchorRef.value?.querySelector<HTMLElement>(".reader-title") ??
    headerCardAnchorRef.value;
  if (!targetEl) return;
  const rect = targetEl.getBoundingClientRect();
  const next = rect.bottom < 64 && getAppScrollTop() > 16;
  if (headerCardScrolledOut.value !== next) {
    headerCardScrolledOut.value = next;
    syncReaderHeaderContext();
  }
}

watch(
  () => [detail.value?.id, detail.value?.title],
  async () => {
    headerCardScrolledOut.value = false;
    syncReaderHeaderContext();
    await nextTick();
    if (!unmounted && detail.value) {
      attachHeaderCardObserver();
      recheckHeaderCardScrolledOut();
    }
  },
);

async function exportConversationPdf(
  options?: SharedExportContentOptions,
  targetDetail?: ConversationDetail,
) {
  const exportSource = targetDetail ?? detail.value;
  if (pdfExporting.value || !exportSource) return;
  const currentTitle = exportSource.title?.trim() || exportSource.id || "conversation";
  pdfExporting.value = true;
  try {
    const docHtml = buildPdfDocumentHtml(exportSource, {
      includeThoughts: options?.includeThoughts ?? true,
      includeGrounding: options?.includeGrounding ?? true,
      includeMetadata: options?.includeMetadata ?? true,
      sourceLabel: activePlugin.value?.title || exportSource.source,
      baseHref: typeof window !== "undefined" ? `${window.location.origin}/` : undefined,
    });

    if (typeof window !== "undefined" && window.archiveDesktop?.exportPdf) {
      const res = await window.archiveDesktop.exportPdf({
        title: currentTitle,
        html: docHtml,
      });
      if (res.canceled) return;
      if (res.ok) {
        pushToast({
          tone: "success",
          title: "已导出 PDF",
          detail: res.filename || `${currentTitle}.pdf`,
          actionLabel: window.archiveDesktop.revealLastExportedPdf ? "在文件夹中查看" : undefined,
          onAction: window.archiveDesktop.revealLastExportedPdf
            ? () => void window.archiveDesktop?.revealLastExportedPdf?.()
            : undefined,
        });
      } else {
        pushToast({
          tone: "error",
          title: "导出 PDF 失败",
          detail: res.error || "请稍后重试",
        });
      }
      return;
    }

    await printHtmlInHiddenIframe(docHtml, currentTitle);
  } catch (err) {
    pushToast({
      tone: "error",
      title: "导出 PDF 失败",
      detail: err instanceof Error ? err.message : "请稍后重试",
    });
  } finally {
    pdfExporting.value = false;
  }
}

function openFloatingComposer() {
  if (!detail.value || !isLocalAssistant.value) return;
  viewport.tocOpen.value = false;
  viewport.viewMenuOpen.value = false;
  composerOpen.value = true;
}

function selectedExcerpt() {
  const excerpt = takeSelection();
  if (!excerpt) pushToast({ tone: "info", title: "请在同一条消息的正文内选择文字" });
  return excerpt;
}

function toggleFloatingComposer() {
  if (!detail.value || !isLocalAssistant.value) return;
  if (hasSelection.value) {
    if (collab.composerBusy.value) return;
    const excerpt = selectedExcerpt();
    if (!excerpt) return;
    collab.composerExcerpts.value.push(excerpt);
    openFloatingComposer();
    composerPopoverRef.value?.switchToDirectAndFocus();
    return;
  }
  if (composerOpen.value) {
    composerOpen.value = false;
    collab.userPickedSendMode.value = false;
    return;
  }
  openFloatingComposer();
}

function openReferencePreview(title: string, subtitle: string, instructionText: string, references: MailReference[]) {
  collab.openTailMenuId.value = null;
  previewState.value = { open: true, title, subtitle, instructionText, references };
}

function openConversationRename() {
  if (!detail.value || !activePlugin.value?.capabilities.supportsConversationRename) return;
  renameState.value = { open: true, kind: "conversation", initialValue: detail.value.title, cwd: "", saving: false, error: "" };
}

function openWorkspaceRename() {
  if (!detail.value?.cwd) return;
  const alias = sources.getWorkspaceAlias(sourceId.value, detail.value.cwd);
  renameState.value = { open: true, kind: "workspace", initialValue: alias, cwd: detail.value.cwd, saving: false, error: "" };
}

async function submitRename(nextValue: string) {
  if (!detail.value || renameState.value.saving) return;
  renameState.value.saving = true;
  renameState.value.error = "";
  try {
    if (renameState.value.kind === "conversation") {
      const res = await sources.renameConversation(sourceId.value, detail.value.id, nextValue);
      detail.value = { ...detail.value, title: res.title };
      document.title = `${res.title} ${activePlugin.value?.title || PRODUCT.productName}`;
      syncReaderHeaderContext();
      renameState.value.open = false;
      pushToast({ tone: "success", title: "已重命名对话" });
    } else {
      await sources.renameWorkspace(sourceId.value, renameState.value.cwd, nextValue);
      renameState.value.open = false;
      pushToast({ tone: "success", title: nextValue ? "已更新项目显示名称" : "已恢复默认目录名" });
    }
  } catch (err) {
    renameState.value.error = err instanceof Error ? err.message : "保存失败";
  } finally {
    renameState.value.saving = false;
  }
}

function toggleAllThoughts() {
  forceThoughtExpanded.value = forceThoughtExpanded.value === true ? false : true;
}

function toggleAllTools() {
  forceToolsExpanded.value = forceToolsExpanded.value === true ? false : true;
}

watchEffect(() => {
  readerExport.syncContext({
    detail: detail.value,
    sourceId: sourceId.value,
    activePlugin: activePlugin.value,
    activeTurn: Math.max(1, viewport.activeTurn.value || 1),
    headerScrolledOut: headerCardScrolledOut.value,
    pdfExporting: pdfExporting.value,
    onExportPdf: exportConversationPdf,
  });
});

function openQuoteCreateDialog() {
  if (!detail.value || !canCreateAny.value) return;
  if (hasSelection.value) {
    const excerpt = selectedExcerpt();
    if (!excerpt) return;
    createExcerpt.value = excerpt;
  } else createExcerpt.value = null;
  quoteCreateOpen.value = true;
}

function onQuoteCreated(payload: { sourceId: string; conversationId?: string; openAfter: boolean }) {
  quoteCreateOpen.value = false;
  if (payload.openAfter && payload.conversationId) {
    void router.push({
      path: `/read/${encodeURIComponent(payload.sourceId)}/${encodeURIComponent(payload.conversationId)}`,
      query: { creating: "1" },
    });
  }
}

async function loadConversation() {
  const id = conversationId.value;
  if (!id) return;
  const reqSeq = ++loadSeq;
  collab.splitMenuOpen.value = false;
  viewport.viewMenuOpen.value = false;
  collab.openTailMenuId.value = null;
  viewport.hasUpdates.value = false;
  quoteCreateOpen.value = false;
  createExcerpt.value = null;
  viewport.resetDockVisibility();
  headerCardScrolledOut.value = false;
  detail.value = null;
  syncReaderHeaderContext();
  detailAbortController?.abort();
  const controller = new AbortController();
  detailAbortController = controller;

  loading.value = true;
  creatingWait.value = route.query.creating === "1";
  error.value = "";
  viewport.tocOpen.value = false;
  composerOpen.value = false;
  forceThoughtExpanded.value = null;
  forceToolsExpanded.value = null;
  viewport.resumePrompt.value = null;
  viewport.activeTurn.value = 1;

  try {
    await sources.loadStatus();
    const mailboxReady = isLocalAssistant.value
      ? sources.loadMailbox().catch(() => undefined)
      : Promise.resolve();
    if (unmounted || reqSeq !== loadSeq) return;

    const isCreating = route.query.creating === "1";
    const deadline = isCreating ? Date.now() + 25_000 : Date.now();
    let loaded: ConversationDetail | null = null;
    while (!unmounted && reqSeq === loadSeq && !controller.signal.aborted) {
      try {
        loaded = await sources.loadDetail(sourceId.value, id, isCreating, controller.signal);
        break;
      } catch (err) {
        if (!isCreating || controller.signal.aborted || Date.now() >= deadline) throw err;
        await new Promise((r) => setTimeout(r, 900));
      }
    }
    await mailboxReady;
    if (!loaded || unmounted || reqSeq !== loadSeq) return;

    creatingWait.value = false;
    detail.value = loaded;
    void sources.recordSourceVisit(sourceId.value);
    if (loaded.cwd && sources.getBucket(sourceId.value).items.length === 0 && !sources.getBucket(sourceId.value).loadingList) {
      void sources.loadList(sourceId.value);
    }
    viewport.activeTurn.value = loaded.messages[0]?.turnNumber ?? 1;
    viewport.unlockManualScroll();
    document.title = `${loaded.title} ${activePlugin.value?.title || PRODUCT.productName}`;
    await viewport.applyLoadedPosition(loaded, () => !unmounted && reqSeq === loadSeq);
    recheckHeaderCardScrolledOut();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!unmounted && reqSeq === loadSeq) recheckHeaderCardScrolledOut();
      });
    }
    if (route.query.creating === "1") {
      const nextQuery = { ...route.query };
      delete nextQuery.creating;
      void router.replace({ query: nextQuery });
    }
  } catch (err) {
    if (unmounted || controller.signal.aborted || reqSeq !== loadSeq) return;
    creatingWait.value = false;
    error.value = err instanceof Error ? err.message : "读取对话详情失败";
  } finally {
    if (!unmounted && reqSeq === loadSeq) {
      loading.value = false;
      creatingWait.value = false;
    }
  }
}

async function refreshConversationNow() {
  const id = conversationId.value;
  if (!id || !isLocalAssistant.value || manualRefreshing.value) return;
  const startSeq = loadSeq;
  manualRefreshing.value = true;
  const wasAtTail = viewport.isScrolledNearTail(120);
  try {
    void sources.loadMailbox();
    const fresh = await sources.loadDetail(sourceId.value, id, true);
    if (unmounted || startSeq !== loadSeq || conversationId.value !== id) return;
    const prevTotal = viewport.totalMessages.value;
    detail.value = fresh;
    await viewport.syncWindowAfterReload(prevTotal, fresh.messages.length, wasAtTail, () => !unmounted && startSeq === loadSeq && conversationId.value === id);
  } catch {
    // ignore transient disk read contention
  } finally {
    manualRefreshing.value = false;
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (document.querySelector("dialog[open]")) return;
  const target = event.target as Node | null;
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  const insideFloating = Boolean(
    floatingRef.value && ((target && floatingRef.value.contains(target)) || path.includes(floatingRef.value)),
  );
  if (viewport.tocOpen.value && !insideFloating) {
    viewport.tocOpen.value = false;
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) viewport.unlockManualScroll();
  if (event.key !== "Escape") return;
  if (document.querySelector("dialog[open]")) return;
  const hasChildDialog =
    readerExport.selectiveDialogOpen.value || quoteCreateOpen.value || refPickerOpen.value || renameState.value.open || previewState.value.open || collab.restartConfirm.value.open || settingsOpen.value || autoCollabOpen.value;
  if (hasChildDialog) return;
  if (viewport.viewMenuOpen.value) { viewport.viewMenuOpen.value = false; return; }
  if (composerOpen.value) { composerOpen.value = false; return; }
  if (viewport.tocOpen.value) viewport.tocOpen.value = false;
}

watch([sourceId, conversationId], () => { void loadConversation(); });
watch(
  () => collab.tailPendingItems.value.length,
  async (nextLen, prevLen) => {
    if (!detail.value || loading.value || nextLen <= (prevLen ?? 0)) return;
    if (viewport.hiddenLaterCount.value === 0 && viewport.isScrolledNearTail(260)) {
      await nextTick();
      const scrollEl = getAppScrollEl();
      if (scrollEl) {
        scrollAppTo({ top: scrollEl.scrollHeight, behavior: "smooth" });
      }
    }
  },
);
watch(
  [activeRunningTailTask, () => collab.tailPendingItems.value.length, forceToolsExpanded, forceThoughtExpanded],
  async () => {
    await nextTick();
    viewport.syncInlineStopState();
  },
);
watch(() => [route.query.msg, route.query.turn], async () => {
  if (detail.value) await viewport.scrollToQueryTarget();
});

onMounted(() => {
  void loadConversation();
  document.addEventListener("pointerdown", onDocumentPointerDown);
  window.addEventListener("keydown", onKeyDown);
});

onBeforeUnmount(() => {
  unmounted = true;
  loadSeq += 1;
  detailAbortController?.abort();
  headerCardObserver?.disconnect();
  headerCardObserver = null;
  headerCtx.resetReaderHeader();
  readerExport.resetContext();
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  window.removeEventListener("keydown", onKeyDown);
  document.title = PRODUCT.productName;
});
</script>

<template>
  <div class="reader-shell" :class="{ 'has-outline': Boolean(detail && userTurns.length > 0) }">
    <main class="reader-main">
      <UiEmptyState
        v-if="loading && !detail"
        variant="loading"
        :text="creatingWait ? '正在初始化新对话并等待首轮响应…' : '正在加载对话正文与公式排版...'"
      />

      <UiAlert v-else-if="error && !detail" tone="error">
        <span style="display: inline-flex; align-items: center; gap: 8px">
          <UiIcon name="alert" :size="18" />
          <span>{{ error }}</span>
        </span>
        <template #action>
          <div style="display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0">
            <UiButton variant="tonal" size="sm" @click="loadConversation">重试</UiButton>
            <UiButton variant="outlined" size="sm" @click="router.push(backRoute)">返回总览</UiButton>
          </div>
        </template>
      </UiAlert>

      <template v-else-if="detail">
        <div ref="headerCardAnchorRef" class="reader-header-anchor">
          <ReaderHeaderCard
            :detail="detail"
            :source-id="sourceId"
            :active-plugin="activePlugin"
            :is-local-assistant="isLocalAssistant"
            :is-conversation-running="collab.isConversationRunning.value"
            :is-current-standby="collab.isCurrentStandby.value"
            :has-queued-standby="Boolean(collab.queuedStandbyItem.value)"
            :status-label="collab.statusLabel.value"
            :composer-busy="collab.composerBusy.value"
            :pdf-exporting="pdfExporting"
            @open-rename="openConversationRename"
            @open-rename-workspace="openWorkspaceRename"
            @open-settings="settingsOpen = true"
            @open-auto-collab="autoCollabOpen = true"
            @stop-standby="collab.stopCurrentStandby"
            @print="exportConversationPdf"
          />
        </div>

        <div :ref="(el) => (viewport.streamContainerRef.value = el as HTMLElement | null)" class="reader-stream">
          <div v-if="viewport.hiddenEarlierCount.value > 0" class="window-boundary-bar">
            <span class="md3e-tabular">上方还有 {{ viewport.hiddenEarlierCount.value }} 条消息未展开</span>
            <div style="display: inline-flex; gap: 8px; flex-wrap: wrap">
              <UiButton variant="tonal" size="sm" @click="viewport.loadEarlier">加载更早 {{ Math.min(LOAD_STEP, viewport.hiddenEarlierCount.value) }} 条</UiButton>
              <UiButton variant="text" tone="primary" size="sm" @click="viewport.jumpToStart">回到第 1 轮</UiButton>
            </div>
          </div>

          <ConversationMessage
            v-for="msg in viewport.visibleMessages.value"
            :key="msg.id"
            :message="msg"
            :source-id="detail.source"
            :force-thought-expanded="forceThoughtExpanded"
            :force-tools-expanded="forceToolsExpanded"
            :highlighted="viewport.highlightedMessageId.value === msg.id"
          />

          <div v-if="viewport.hiddenLaterCount.value > 0" :ref="(el) => (viewport.bottomSentinelRef.value = el as HTMLElement | null)" class="window-boundary-bar">
            <span class="md3e-tabular">下方还有 {{ viewport.hiddenLaterCount.value }} 条消息，向下滚动自动加载</span>
            <div style="display: inline-flex; gap: 8px; flex-wrap: wrap">
              <UiButton variant="tonal" size="sm" @click="viewport.loadLater">加载后续 {{ Math.min(LOAD_STEP, viewport.hiddenLaterCount.value) }} 条</UiButton>
              <UiButton variant="text" tone="primary" size="sm" @click="viewport.jumpToEnd">直达末尾</UiButton>
            </div>
          </div>

          <ReaderStreamTailTasks
            v-if="isLocalAssistant && collab.tailPendingItems.value.length > 0"
            :items="collab.tailPendingItems.value"
            :total-turns="totalTurns"
            :latest-user-text="latestUserMessageText"
            :can-cli-run-now="collab.canCliRunNow.value"
            :conversation-busy="collab.isConversationRunning.value"
            :busy="collab.composerBusy.value"
            :external-open-action="externalOpenAction"
            :is-tail-item-running="collab.isTailItemRunning"
            :tail-hint-for="collab.tailHintFor"
            :probe-summaries="collab.probeSummaries.value"
            :probing-ids="collab.probingTailIds.value"
            @run="(item, retryReview) => collab.runTailItem(item, retryReview)"
            @reset-hops="collab.resetTailHops"
            @probe-peer="collab.probeTailPeer"
            @resolve-review="(item, action) => collab.resolveTailReview(item, action)"
            @cancel="collab.cancelTailItem"
            @request-stop="requestStopReaderTask"
            @copy="collab.copyTailItem"
            @copy-pull="collab.copyTailPullPrompt"
            @preview="(item) => openReferencePreview('待发送任务全文', `${item.originLabel || '手动追加'} → ${detail!.title}`, item.content, item.references ?? [])"
            @preview-ref="(refItem) => openReferencePreview('参考对话内容预览', '以下内容附带 MCP 索引供目标助手按需读取', '', [refItem])"
            @open-external="openExternalClient"
          />

          <UiCard v-if="!isLocalAssistant" shape="lg" class="reader-tail-section" style="padding: 16px 20px; font-size: 13px; color: var(--m3-on-surface-variant)">
            此对话为云盘下载的本地静态归档，不可直接续聊；可在本地编程助手对话底部的「跨助手协作」中将其选为参考源。
          </UiCard>
        </div>

        <div
          :ref="(el) => { floatingRef = el as HTMLElement | null; viewport.floatingWrapRef.value = el as HTMLElement | null; }"
          class="reader-floating-wrap"
          :class="{ 'is-composer-open': composerOpen }"
          @mouseenter="viewport.dockHovered.value = true"
          @mouseleave="viewport.dockHovered.value = false"
          @focusin="viewport.dockFocused.value = true"
          @focusout="viewport.onDockFocusOut(floatingRef, $event)"
        >
          <div
            v-if="!composerOpen && !viewport.tocOpen.value && !viewport.viewMenuOpen.value && (viewport.resumePrompt.value || viewport.hasUpdates.value)"
            class="reader-float-pill-group"
            :class="{ 'has-both': Boolean(viewport.resumePrompt.value && viewport.hasUpdates.value) }"
          >
            <div v-if="viewport.resumePrompt.value" class="reader-float-pill reader-float-pill--tonal">
              <UiButton
                variant="bare"
                class="reader-float-pill-action"
                @click="viewport.scrollToTurn(viewport.resumePrompt.value!.messageId, viewport.resumePrompt.value!.turnNumber)"
              >
                <span class="md3e-tabular">回到上次读的第 {{ viewport.resumePrompt.value.turnNumber }} 轮</span>
              </UiButton>
              <UiIconButton
                variant="bare"
                class="reader-float-pill-dismiss"
                aria-label="忽略续读提示"
                @click="viewport.dismissResumePrompt()"
              >
                <UiIcon name="close" :size="14" />
              </UiIconButton>
            </div>

            <UiButton
              v-if="viewport.hasUpdates.value"
              variant="bare"
              class="reader-float-pill reader-float-pill--primary"
              @click="viewport.jumpToEnd"
            >
              <span>有新消息，查看末尾</span>
            </UiButton>
          </div>

          <ReaderComposerPopover
            ref="composerPopoverRef"
            :conversation-id="detail.id"
            :open="composerOpen"
            :source-id="sourceId"
            :title="detail.title"
            :source-uri="detail.sourceUri"
            :client-channel="detail.clientChannel"
            :is-local-assistant="isLocalAssistant"
            :can-create-any="canCreateAny"
            :external-open-action="externalOpenAction"
            :is-current-standby="collab.isCurrentStandby.value"
            :has-queued-standby="Boolean(collab.queuedStandbyItem.value)"
            :client-connected="collab.clientConnected.value"
            :supports-direct-wake="collab.supportsDirectWake.value"
            :can-cli-run-now="collab.canCliRunNow.value"
            :can-select-model="collab.canSelectModel.value"
            :model-id="collab.selectedModelId.value"
            :planner="collab.selectedPlanner.value"
            :effort="collab.selectedEffort.value"
            :service-tier="collab.selectedServiceTier.value"
            :composer-input="collab.composerInput.value"
            :composer-excerpts="collab.composerExcerpts.value"
            @remove-excerpt="collab.composerExcerpts.value.splice($event, 1)"
            :composer-refs="collab.composerRefs.value"
            :composer-busy="collab.composerBusy.value"
            :composer-error="collab.composerError.value"
            :composer-notice="collab.composerNotice.value"
            :tail-pending-items="collab.tailPendingItems.value"
            :visible-tail-pending-items="collab.visibleTailPendingItems.value"
            :hidden-tail-pending-count="collab.hiddenTailPendingCount.value"
            :active-send-option="collab.activeSendOption.value"
            :is-tail-item-running="collab.isTailItemRunning"
            :tail-hint-for="collab.tailHintFor"
            :probe-summaries="collab.probeSummaries.value"
            :probing-ids="collab.probingTailIds.value"
            @close="composerOpen = false; collab.userPickedSendMode.value = false"
            @update:composer-input="collab.composerInput.value = $event"
            @update:model-id="collab.updateModelSelection({ modelId: $event })"
            @update:planner="collab.updateModelSelection({ planner: $event })"
            @update:effort="collab.updateModelSelection({ effort: $event })"
            @update:service-tier="collab.updateModelSelection({ serviceTier: $event })"
            @submit="collab.submitComposer"
            @open-auto-collab="autoCollabOpen = true"
            @stop-standby="collab.stopCurrentStandby"
            @open-ref-picker="refPickerOpen = true"
            @open-create-from-ref="openQuoteCreateDialog"
            @open-external="openExternalClient"
            @remove-ref="collab.removeComposerRef"
            @connect-client="collab.connectCurrentClient"
            @open-global-queue="openGlobalQueueDialog"
            @preview="openReferencePreview"
            @run-tail="collab.runTailItem"
            @reset-hops="collab.resetTailHops"
            @probe-peer="collab.probeTailPeer"
            @resolve-review="collab.resolveTailReview"
            @cancel-tail="collab.cancelTailItem"
            @request-stop-item="requestStopReaderTask"
            @copy-tail="collab.copyTailItem"
            @copy-pull="collab.copyTailPullPrompt"
          />

          <ReaderFloatingDock
            :toc-open="viewport.tocOpen.value"
            :view-menu-open="viewport.viewMenuOpen.value"
            :user-turns="userTurns"
            :active-turn="viewport.activeTurn.value"
            :total-turns="totalTurns"
            :has-tool-calls="hasToolCalls"
            :has-thoughts="hasThoughts"
            :all-tools-open="allToolsOpen"
            :all-thoughts-open="allThoughtsOpen"
            :can-scroll-vertically="viewport.canScrollVertically.value"
            :is-at-top="viewport.isAtTop.value"
            :has-updates="viewport.hasUpdates.value"
            :is-local-assistant="isLocalAssistant"
            :can-create-any="canCreateAny"
            :manual-refreshing="manualRefreshing"
            :has-selection="hasSelection"
            :queue-selection="collab.activeSendOption.value.mode === 'auto'"
            :is-dock-hidden="!hasSelection && viewport.isDockHidden.value"
            :composer-open="composerOpen"
            :tail-pending-count="collab.tailPendingItems.value.length"
            :has-running-task="Boolean(activeRunningTailTask)"
            :can-stop-running-task="
              activeRunningTailTask
                ? activeRunningTailTask.canAbort !== false && !composerOpen && !viewport.inlineStopUnobstructed.value
                : false
            "
            @update:toc-open="(v) => { viewport.tocOpen.value = v; if (v) composerOpen = false; }"
            @update:view-menu-open="(v) => { viewport.viewMenuOpen.value = v; if (v) composerOpen = false; }"
            @scroll-to-turn="viewport.scrollToTurn"
            @toggle-tools="toggleAllTools"
            @toggle-thoughts="toggleAllThoughts"
            @edge-jump="viewport.handleEdgeJump"
            @refresh-now="refreshConversationNow"
            @open-create-from-ref="openQuoteCreateDialog"
            @toggle-composer="toggleFloatingComposer"
            @stop-running-task="() => { if (activeRunningTailTask) requestStopReaderTask(activeRunningTailTask); }"
          />
        </div>

        <SelectiveExportDialog />
        <ReferencePickerDialog :open="refPickerOpen" :initial-references="collab.composerRefs.value" :exclude-source="detail.source" :exclude-id="detail.id" @close="refPickerOpen = false" @confirm="handleRefsConfirmed" />
        <MessagePreviewDialog :open="previewState.open" :title="previewState.title" :subtitle="previewState.subtitle" :instruction-text="previewState.instructionText" :references="previewState.references" @close="previewState.open = false" />
        <RestartConfirmDialog :open="collab.restartConfirm.value.open" :action-label="collab.restartConfirm.value.actionLabel" :probe="collab.restartConfirm.value.probe" @cancel="collab.restartConfirm.value.open = false; collab.restartConfirm.value.run = null" @confirm="collab.confirmRestartAction" />
        <StopTaskConfirmDialog
          :open="Boolean(stopReaderTaskItem)"
          :target-label="detail.title"
          :step-count="stopReaderTaskItem?.targetProgress?.toolCallCount ?? 0"
          :busy="collab.composerBusy.value"
          :error-text="stopReaderTaskError"
          @cancel="() => { if (!collab.composerBusy.value) { stopReaderTaskItem = null; stopReaderTaskError = ''; } }"
          @confirm="confirmStopReaderTask"
        />
        <RunSettingsDialog :open="settingsOpen" :detail="detail" @close="settingsOpen = false" />
        <AutoCollabDialog v-if="isLocalAssistant" :open="autoCollabOpen" :current-source="(sourceId as Harness)" :current-conversation-id="detail.id" :current-title="detail.title" :current-cwd="detail.cwd" :current-source-uri="detail.sourceUri" :current-client-channel="detail.clientChannel" :current-running="collab.isConversationRunning.value" @close="autoCollabOpen = false" @started="void sources.loadMailbox()" />
        <CreateConversationDialog
          :open="quoteCreateOpen"
          mode="quote"
          :initial-source-id="preferredCreateSource"
          :initial-cwd="detail.cwd"
          :initial-references="initialQuoteRefs"
          :initial-excerpt="createExcerpt"
          :exclude-source="detail.source"
          :exclude-id="detail.id"
          @close="quoteCreateOpen = false"
          @created="onQuoteCreated"
        />
        <RenameDialog
          :open="renameState.open"
          :title="renameState.kind === 'conversation' ? '重命名对话' : '设置项目显示名称'"
          :description="renameState.kind === 'workspace' ? '仅修改应用内显示名称，不改动本地磁盘文件夹。' : ''"
          :placeholder="renameState.kind === 'conversation' ? '输入新的对话标题' : '留空将恢复默认目录名'"
          :initial-value="renameState.initialValue"
          :allow-empty="renameState.kind === 'workspace'"
          :reset-label="renameState.kind === 'workspace' ? '恢复默认目录名' : ''"
          :saving="renameState.saving"
          :error="renameState.error"
          @close="renameState.open = false"
          @submit="submitRename"
        />
      </template>
    </main>

    <ReaderTurnOutline
      v-if="showRightOutline"
      :user-turns="userTurns"
      :active-turn="viewport.activeTurn.value"
      :total-turns="totalTurns"
      @scroll-to-turn="viewport.scrollToTurn"
    />
  </div>
</template>
