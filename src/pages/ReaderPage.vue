<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { isMailNeedsReview, isPendingMail } from "../../shared/mail-status";
import type {
  ActiveTaskProbe,
  ContextMail,
  ConversationDetail,
  ExporterOptionSpec,
  ExporterPluginSummary,
  Harness,
  MailReference,
  SendModePreference,
} from "../../shared/types";
import AppIcon from "../components/AppIcon.vue";
import AutoCollabDialog from "../components/AutoCollabDialog.vue";
import ConversationMessage from "../components/ConversationMessage.vue";
import MessagePreviewDialog from "../components/MessagePreviewDialog.vue";
import PendingMailCard from "../components/PendingMailCard.vue";
import PluginIcon from "../components/PluginIcon.vue";
import ReferencePickerDialog from "../components/ReferencePickerDialog.vue";
import RestartConfirmDialog from "../components/RestartConfirmDialog.vue";
import RunSettingsDialog from "../components/RunSettingsDialog.vue";
import {
  enqueueAndRunMailbox,
  fetchActiveTasks,
  fetchLiveUpdate,
  resolveMailboxReview,
  runExporterPlugin,
  updateMailbox,
} from "../lib/api";
import { buildPullPromptText, formatDateTime } from "../lib/format";
import { writeClipboard } from "../lib/markdown";
import {
  getReadingProgressForSource,
  resolveProgressKey,
  saveReadingProgress,
  type ReadingProgressEntry,
} from "../lib/progress";
import {
  getAppScrollEl,
  getAppScrollHeight,
  getAppScrollTop,
  getAppViewportHeight,
  scrollAppBy,
  scrollAppTo,
} from "../lib/scroll-viewport";
import { useSourcesStore } from "../stores/sources";
import { useTheme } from "../theme/plugin";

const INITIAL_WINDOW = 12;
const LOAD_STEP = 24;
const JUMP_BEFORE = 6;
const JUMP_AFTER = 14;

const route = useRoute();
const sources = useSourcesStore();
const theme = useTheme();
const openGlobalQueueDialog = inject<() => void>("openQueueDialog", () => {});
const openPluginsDialog = inject<() => void>("openPluginsDialog", () => {});

const detail = ref<ConversationDetail | null>(null);
const loading = ref(true);
const error = ref("");
const tocOpen = ref(false);
const tocQuery = ref("");
const composerOpen = ref(false);
const sysInstOpen = ref(false);
const settingsOpen = ref(false);
const autoCollabOpen = ref(false);
const liveStandbyWaiting = ref(false);
const hasUpdates = ref(false);
const exportMenuOpen = ref(false);
const exportBusy = ref(false);
const exportError = ref("");
const exporterOptions = reactive<Record<string, Record<string, boolean>>>({});
const moreMenuOpen = ref(false);
const splitMenuOpen = ref(false);
const viewMenuOpen = ref(false);
const openTailMenuId = ref<string | null>(null);
const refPickerOpen = ref(false);
const forceThoughtExpanded = ref<boolean | null>(null);
const forceToolsExpanded = ref<boolean | null>(null);
const activeTurn = ref(1);
const highlightedMessageId = ref("");
const resumePrompt = ref<ReadingProgressEntry | null>(null);
const cwdCopied = ref(false);
const isAtTop = ref(true);
const canScrollVertically = ref(false);
const dockHidden = ref(false);
const dockHovered = ref(false);
const dockFocused = ref(false);
const dockPinnedVisible = computed(
  () =>
    composerOpen.value ||
    tocOpen.value ||
    viewMenuOpen.value ||
    hasUpdates.value ||
    dockHovered.value ||
    dockFocused.value ||
    !canScrollVertically.value,
);
const isDockHidden = computed(() => dockHidden.value && !dockPinnedVisible.value);
const manualRefreshing = ref(false);
const titleHeadingRef = ref<HTMLElement | null>(null);
const titleExpanded = ref(false);
const titleOverflows = ref(false);

const composerInput = ref("");
const composerRefs = ref<MailReference[]>([]);
const composerBusy = ref(false);
const composerError = ref("");
const composerNotice = ref("");
const selectedSendMode = ref<SendModePreference>("now");
const userPickedSendMode = ref(false);
const runningTailIds = ref<Set<string>>(new Set());

const previewState = ref<{
  open: boolean;
  title: string;
  subtitle: string;
  instructionText: string;
  references: MailReference[];
}>({
  open: false,
  title: "",
  subtitle: "",
  instructionText: "",
  references: [],
});

const restartConfirm = ref<{
  open: boolean;
  actionLabel: string;
  probe: ActiveTaskProbe | null;
  run: (() => Promise<void>) | null;
}>({
  open: false,
  actionLabel: "",
  probe: null,
  run: null,
});

const windowStart = ref(0);
const windowEnd = ref(INITIAL_WINDOW);

const floatingRef = ref<HTMLElement | null>(null);
const exportAnchorRef = ref<HTMLElement | null>(null);
const moreAnchorRef = ref<HTMLElement | null>(null);
const splitAnchorRef = ref<HTMLElement | null>(null);
const viewAnchorRef = ref<HTMLElement | null>(null);
const composerTextareaRef = ref<HTMLTextAreaElement | null>(null);
const bottomSentinelRef = ref<HTMLElement | null>(null);
const tocInputRef = ref<HTMLInputElement | null>(null);
const tocListRef = ref<HTMLUListElement | null>(null);

let bottomObserver: IntersectionObserver | null = null;
let titleResizeObserver: ResizeObserver | null = null;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;
let progressTimer: ReturnType<typeof setTimeout> | null = null;
let composerNoticeTimer: ReturnType<typeof setTimeout> | null = null;
let composerPollTimer: ReturnType<typeof setInterval> | null = null;
let programmaticScrollTimer: ReturnType<typeof setTimeout> | null = null;
let scrollRafId: number | null = null;
let isProgrammaticScroll = false;
let pinnedAfterJump = false;
let pinnedScrollY = 0;
let lastDockScrollTop = 0;
let dockScrollDelta = 0;
let detailAbortController: AbortController | null = null;
let loadSeq = 0;
let isWindowUpdating = false;
let unmounted = false;
const pendingRafIds = new Set<number>();

function scheduleRaf(cb: () => void) {
  if (unmounted || typeof requestAnimationFrame !== "function") return;
  const rafId = requestAnimationFrame(() => {
    pendingRafIds.delete(rafId);
    if (!unmounted) cb();
  });
  pendingRafIds.add(rafId);
}

const sourceId = computed(() =>
  typeof route.params.sourceId === "string" && route.params.sourceId
    ? route.params.sourceId
    : sources.enabledPlugins.value[0]?.id ?? "",
);
const conversationId = computed(() =>
  typeof route.params.id === "string" ? route.params.id : "",
);
const activePlugin = computed(() => sources.getPlugin(sourceId.value));
const backRoute = computed(() => `/source/${sourceId.value}`);
const isLocalAssistant = computed(() =>
  Boolean(activePlugin.value?.capabilities.supportsCollaboration),
);
const progressKey = computed(() =>
  resolveProgressKey(sourceId.value, conversationId.value),
);

function normalizeLocalPath(raw?: string): string {
  if (!raw) return "";
  return raw.trim().replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
}

const isConversationRunning = computed(
  () =>
    detail.value?.activityState === "writing" ||
    detail.value?.activityState === "waiting_tool",
);

const queuedStandbyItem = computed(
  () =>
    tailPendingItems.value.find(
      (item) =>
        item.status === "queued" &&
        !isMailNeedsReview(item) &&
        item.collabKind === "standby",
    ) ?? null,
);

const isCurrentStandby = computed(() => {
  if (!isLocalAssistant.value || !detail.value) return false;
  return (
    liveStandbyWaiting.value ||
    Boolean(
      sources.isConversationStandby(
        sourceId.value,
        detail.value.id,
        detail.value.cwd,
      ),
    )
  );
});

const statusLabel = computed(() => {
  if (detail.value?.activityState === "writing") return "生成中";
  if (detail.value?.activityState === "waiting_tool") return "调用工具中";
  if (isCurrentStandby.value) return "待命接收中";
  if (queuedStandbyItem.value) return "待启动自动待命";
  return "空闲";
});

const lastUpdatedText = computed(() => {
  const iso =
    detail.value?.endedAt ||
    detail.value?.updatedAt ||
    detail.value?.lastActivityAt;
  const formatted = formatDateTime(iso);
  return formatted ? `最后更新于 ${formatted}` : "";
});

const clientConnected = computed(() => {
  if (!isLocalAssistant.value) return true;
  const h = sourceId.value as Harness;
  return Boolean(sources.state.clientConnections?.clients?.[h]?.connected);
});

const canCliRunNow = computed(() => {
  if (!isLocalAssistant.value) return false;
  const h = sourceId.value as Harness;
  return (
    sources.canPluginWakeChannel(h, detail.value?.clientChannel) &&
    Boolean(sources.state.mailboxView?.cli?.[h])
  );
});

const tailPendingItems = computed<ContextMail[]>(() => {
  if (!isLocalAssistant.value || !detail.value) return [];
  const items = sources.state.mailboxView?.items ?? [];
  const targetId = detail.value.id.toLowerCase();
  const detailCwd = normalizeLocalPath(detail.value.cwd);
  return items.filter((item) => {
    if (!isPendingMail(item)) return false;
    if (item.targetSource !== sourceId.value) return false;
    if (item.targetConversationId) {
      return item.targetConversationId === targetId;
    }
    return Boolean(detailCwd && item.targetCwd && normalizeLocalPath(item.targetCwd) === detailCwd);
  });
});

const visibleTailPendingItems = computed(() => tailPendingItems.value.slice(0, 2));
const hiddenTailPendingCount = computed(() =>
  Math.max(0, tailPendingItems.value.length - 2),
);

const sendOptions = computed(() => [
  {
    mode: "now" as const,
    label: "立即发送并运行",
    note: canCliRunNow.value
      ? "直接唤醒本地助手继续运行"
      : sources.getCannotWakeHint(sourceId.value, detail.value?.clientChannel) ||
        "未检测到本地运行入口，请安装或重启客户端后重试",
    disabled: !canCliRunNow.value,
  },
  {
    mode: "auto" as const,
    label: "本轮结束后自动发送",
    note: "等待当前回复完成后注入",
    disabled: false,
  },
  {
    mode: "next" as const,
    label: "下次提问时附上",
    note: "预存并在下次发话时带上",
    disabled: false,
  },
]);

const activeSendOption = computed(() => {
  const opts = sendOptions.value;
  const preferred = opts.find((o) => o.mode === selectedSendMode.value && !o.disabled);
  return preferred ?? opts.find((o) => !o.disabled) ?? opts[0];
});

const totalMessages = computed(() => detail.value?.messages.length ?? 0);

const visibleMessages = computed(() => {
  if (!detail.value) return [];
  return detail.value.messages.slice(windowStart.value, windowEnd.value);
});

const hiddenEarlierCount = computed(() => windowStart.value);
const hiddenLaterCount = computed(() =>
  Math.max(0, totalMessages.value - windowEnd.value),
);

const userTurns = computed(() => {
  if (!detail.value) return [];
  return detail.value.messages
    .filter((m) => m.role === "user")
    .map((m) => {
      const raw =
        m.text.trim() ||
        m.annotations?.[0]?.comment?.trim() ||
        m.questionReplies?.[0]?.answer?.trim() ||
        "";
      const flat = raw.replace(/\s+/g, " ").trim();
      return {
        id: m.id,
        turnNumber: m.turnNumber,
        summary:
          (flat ? flat.slice(0, 48) : "") ||
          (m.attachments?.length
            ? `[附件 ${m.attachments.length} 个]`
            : `第 ${m.turnNumber} 轮`),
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

const filteredUserTurns = computed(() => {
  const q = tocQuery.value.trim().toLowerCase();
  if (!q) return userTurns.value;
  if (/^\d+$/.test(q)) {
    const exact = userTurns.value.filter((t) =>
      String(t.turnNumber).includes(q),
    );
    return exact;
  }
  return userTurns.value.filter(
    (t) =>
      t.summary.toLowerCase().includes(q) || String(t.turnNumber).includes(q),
  );
});

const hasThoughts = computed(
  () => (detail.value?.stats.thoughtCount ?? 0) > 0,
);

const allThoughtsOpen = computed(() => forceThoughtExpanded.value === true);

const hasToolCalls = computed(
  () => (detail.value?.stats.toolCallCount ?? 0) > 0,
);

const allToolsOpen = computed(() => forceToolsExpanded.value === true);

const tokenDistribution = computed(() => {
  if (!detail.value) {
    return { userPct: 0, modelPct: 0, thoughtPct: 0, thoughtShare: 0 };
  }
  const s = detail.value.stats;
  const total = Math.max(1, s.totalTokens);
  return {
    userPct: (s.userTokens / total) * 100,
    modelPct: (s.modelTokens / total) * 100,
    thoughtPct: (s.thoughtTokens / total) * 100,
    thoughtShare: Math.round((s.thoughtTokens / total) * 100),
  };
});

function toggleAllThoughts() {
  forceThoughtExpanded.value = forceThoughtExpanded.value === true ? false : true;
}

function toggleAllTools() {
  forceToolsExpanded.value = forceToolsExpanded.value === true ? false : true;
}

function copyCwd() {
  if (!detail.value?.cwd) return;
  void writeClipboard(detail.value.cwd).then(() => {
    cwdCopied.value = true;
    setTimeout(() => {
      cwdCopied.value = false;
    }, 1800);
  }).catch(() => undefined);
}

const showToolStats = computed(
  () =>
    (detail.value?.stats.toolCallCount ?? 0) > 0 ||
    Boolean(activePlugin.value?.capabilities.supportsToolCalls),
);

const showGroundingStats = computed(
  () =>
    (detail.value?.stats.groundingCount ?? 0) > 0 ||
    Boolean(activePlugin.value?.capabilities.supportsGrounding),
);

function toggleCurrentStar() {
  moreMenuOpen.value = false;
  if (!detail.value) return;
  void sources.toggleStar(sourceId.value, detail.value.id);
}

function openSettingsFromMore() {
  moreMenuOpen.value = false;
  settingsOpen.value = true;
}

async function stopCurrentStandby() {
  if (!detail.value || !isLocalAssistant.value) return;
  composerBusy.value = true;
  clearComposerFeedback();
  try {
    await sources.stopStandby({
      targetSource: sourceId.value as Harness,
      targetConversationId: detail.value.id,
      targetCwd: detail.value.cwd,
      chainId: queuedStandbyItem.value?.chainId,
    });
    liveStandbyWaiting.value = false;
    composerNotice.value = "已结束自动待命。";
  } catch (err) {
    composerError.value = err instanceof Error ? err.message : String(err);
  } finally {
    composerBusy.value = false;
  }
}

function syncComposerTextareaHeight() {
  const el = composerTextareaRef.value;
  if (!el) return;
  el.style.height = "auto";
  const clamped = Math.min(176, Math.max(80, el.scrollHeight));
  el.style.height = `${clamped}px`;
  el.style.overflowY = el.scrollHeight > 176 ? "auto" : "hidden";
}

async function openFloatingComposer() {
  if (!detail.value || !isLocalAssistant.value) return;
  tocOpen.value = false;
  viewMenuOpen.value = false;
  composerOpen.value = true;
  await nextTick();
  syncComposerTextareaHeight();
  composerTextareaRef.value?.focus({ preventScroll: true });
}

async function toggleFloatingComposer() {
  if (!detail.value || !isLocalAssistant.value) return;
  if (composerOpen.value) {
    composerOpen.value = false;
    userPickedSendMode.value = false;
    return;
  }
  await openFloatingComposer();
}

function openReferencePreview(title: string, subtitle: string, instructionText: string, references: MailReference[]) {
  openTailMenuId.value = null;
  previewState.value = {
    open: true,
    title,
    subtitle,
    instructionText,
    references,
  };
}

function removeComposerRef(refItem: MailReference) {
  composerRefs.value = composerRefs.value.filter(
    (r) => !(r.source === refItem.source && r.conversationId === refItem.conversationId),
  );
}

async function connectCurrentClient() {
  if (!isLocalAssistant.value) return;
  const h = sourceId.value as Harness;
  composerBusy.value = true;
  composerError.value = "";
  composerNotice.value = "";
  const execute = async () => {
    composerBusy.value = true;
    try {
      await sources.connectClient(h, "install");
      composerNotice.value = "已完成全局自动连接，请在对应客户端中重载配置。";
    } catch (err) {
      composerError.value = err instanceof Error ? err.message : String(err);
    } finally {
      composerBusy.value = false;
    }
  };
  try {
    const probe = await fetchActiveTasks();
    if (probe.busy) {
      composerBusy.value = false;
      restartConfirm.value = {
        open: true,
        actionLabel: `连接 ${activePlugin.value?.name || h}`,
        probe,
        run: execute,
      };
      return;
    }
    await execute();
  } catch (err) {
    composerBusy.value = false;
    composerError.value = err instanceof Error ? err.message : String(err);
  }
}

async function confirmRestartAction() {
  const fn = restartConfirm.value.run;
  restartConfirm.value.open = false;
  restartConfirm.value.run = null;
  if (fn) await fn();
}

async function submitComposer(mode = activeSendOption.value.mode) {
  if (!detail.value || !isLocalAssistant.value || composerBusy.value) return;
  const rawText = composerInput.value.trim();
  if (!rawText && composerRefs.value.length === 0) return;
  const content = rawText || "请结合附带的参考对话完成后续任务。";

  composerBusy.value = true;
  composerError.value = "";
  composerNotice.value = "";
  splitMenuOpen.value = false;
  try {
    const h = sourceId.value as Harness;
    const references = composerRefs.value.length > 0 ? composerRefs.value : undefined;
    const maxHops = sources.state.mcpStatus?.config.defaultMaxHops ?? 3;

    if (mode === "now") {
      const res = await enqueueAndRunMailbox({
        targetSource: h,
        targetConversationId: detail.value.id,
        targetTitle: detail.value.title,
        originLabel: "手动追加",
        content,
        references,
        maxHops,
        confirmed: true,
      });
      composerNotice.value = res.handedToStandby
        ? "当前会话正处于自动待命，已直接转交原会话接收处理。"
        : "已转入后台运行，正文将自动同步。";
    } else {
      await updateMailbox("enqueue", {
        targetSource: h,
        targetConversationId: detail.value.id,
        targetTitle: detail.value.title,
        originLabel: "手动追加",
        deliveryMode: mode === "auto" ? "wake_on_stop" : "next_prompt",
        content,
        references,
        maxHops,
      });
      composerNotice.value =
        mode === "auto"
          ? "已加入末尾队列，将在本轮结束后自动发送。"
          : "已预存，将在下次提问时自动附上。";
    }
    composerInput.value = "";
    composerRefs.value = [];
  } catch (err) {
    composerError.value = err instanceof Error ? err.message : String(err);
  } finally {
    composerBusy.value = false;
    await sources.loadMailbox();
  }
}

function isTailItemRunning(item: ContextMail): boolean {
  return item.status === "running" || runningTailIds.value.has(item.id);
}

function tailHintFor(item: ContextMail): string {
  if (isTailItemRunning(item)) {
    return "已唤醒本地助手在后台续跑，正文将自动同步";
  }
  if (isMailNeedsReview(item)) {
    return (
      item.interruptedReason ||
      "上次运行被中断，请先核对原会话后再决定是否手动重试或标记已处理"
    );
  }
  if (item.status === "queued" && item.lastError) {
    return `上次运行失败：${item.lastError}`;
  }
  if (isConversationRunning.value) {
    return "当前正在生成中，本轮结束后将自动接力处理";
  }
  if (canCliRunNow.value) {
    return "点击右上角「立即运行」直接唤醒继续处理，或复制收件口令到原窗口拉取";
  }
  const cannotWake = sources.getCannotWakeHint(item.targetSource, item.targetClientChannel);
  if (cannotWake) return cannotWake;
  return "未检测到本地运行入口，切回原会话发任意消息或复制收件口令即可自动带入";
}

async function copyTailItem(item: ContextMail) {
  openTailMenuId.value = null;
  clearComposerFeedback();
  try {
    await writeClipboard(item.content);
    composerNotice.value = "已复制指令文本。";
  } catch {
    composerError.value = "无法访问剪贴板，请打开完整内容手动复制。";
  }
}

async function copyTailPullPrompt(item: ContextMail) {
  openTailMenuId.value = null;
  clearComposerFeedback();
  try {
    await writeClipboard(buildPullPromptText(item));
    composerNotice.value = "已复制收件口令，粘贴到原窗口即可拉取执行。";
  } catch {
    composerError.value = "无法访问剪贴板，请打开完整内容手动复制。";
  }
}

function clearComposerFeedback() {
  composerError.value = "";
  composerNotice.value = "";
  if (composerNoticeTimer) {
    clearTimeout(composerNoticeTimer);
    composerNoticeTimer = null;
  }
}

function stopComposerPoll() {
  if (composerPollTimer) {
    clearInterval(composerPollTimer);
    composerPollTimer = null;
  }
}

async function runTailItem(item: ContextMail, retryReview = false) {
  openTailMenuId.value = null;
  composerBusy.value = true;
  runningTailIds.value = new Set([...runningTailIds.value, item.id]);
  clearComposerFeedback();
  try {
    await updateMailbox("resume", {
      id: item.id,
      confirmed: true,
      ...(retryReview ? { retryReview: true } : {}),
    });
    composerNotice.value = "已转入后台运行，正文将自动同步。";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/已在后台运行中|已发送完成/.test(msg)) {
      composerNotice.value = msg;
    } else {
      composerError.value = msg;
    }
  } finally {
    const next = new Set(runningTailIds.value);
    next.delete(item.id);
    runningTailIds.value = next;
    composerBusy.value = false;
    await sources.loadMailbox();
  }
}

async function resolveTailReview(item: ContextMail, action: "done" | "cancel") {
  openTailMenuId.value = null;
  composerBusy.value = true;
  clearComposerFeedback();
  try {
    await resolveMailboxReview({ id: item.id, action });
    composerNotice.value =
      action === "done"
        ? "已标记为已处理并归入历史记录。"
        : "已放弃该中断任务。";
  } catch (err) {
    composerError.value = err instanceof Error ? err.message : String(err);
  } finally {
    composerBusy.value = false;
    await sources.loadMailbox();
  }
}

async function cancelTailItem(item: ContextMail) {
  openTailMenuId.value = null;
  composerBusy.value = true;
  composerError.value = "";
  composerNotice.value = "";
  try {
    await updateMailbox("cancel", { id: item.id });
    composerNotice.value = "已取消该待发送任务。";
  } catch (err) {
    composerError.value = err instanceof Error ? err.message : String(err);
  } finally {
    composerBusy.value = false;
    await sources.loadMailbox();
  }
}

function ensureExporterOptionDefaults(
  exporter: ExporterPluginSummary,
): Record<string, boolean> {
  let state = exporterOptions[exporter.id];
  if (!state) {
    state = {};
    exporterOptions[exporter.id] = state;
  }
  for (const opt of exporter.exporterSpec.options ?? []) {
    if (typeof state[opt.key] !== "boolean") {
      state[opt.key] = opt.defaultValue;
    }
  }
  return state;
}

function getExporterOption(
  exporter: ExporterPluginSummary,
  opt: ExporterOptionSpec,
): boolean {
  return ensureExporterOptionDefaults(exporter)[opt.key] ?? opt.defaultValue;
}

function toggleExporterOption(
  exporter: ExporterPluginSummary,
  opt: ExporterOptionSpec,
): void {
  const state = ensureExporterOptionDefaults(exporter);
  state[opt.key] = !(state[opt.key] ?? opt.defaultValue);
}

function toggleExportMenu(): void {
  exportMenuOpen.value = !exportMenuOpen.value;
  if (exportMenuOpen.value && sources.state.packages.length === 0) {
    void sources.loadPackages();
  }
}

async function executeExporter(exporter: ExporterPluginSummary): Promise<void> {
  if (!detail.value || exportBusy.value) return;
  exportBusy.value = true;
  exportError.value = "";
  const defaults = ensureExporterOptionDefaults(exporter);
  const options: Record<string, boolean> = {};
  for (const opt of exporter.exporterSpec.options ?? []) {
    options[opt.key] = Boolean(defaults[opt.key] ?? opt.defaultValue);
  }
  try {
    const payload = sources.isLocalOverlay(detail.value.source, detail.value.id)
      ? { detail: detail.value, options }
      : { source: detail.value.source, conversationId: detail.value.id, options };
    const result = await runExporterPlugin(exporter.id, payload);
    const blob = new Blob([result.content], { type: result.mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = result.suggestedFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    exportMenuOpen.value = false;
  } catch (err) {
    exportError.value = err instanceof Error ? err.message : "导出失败";
    exportMenuOpen.value = false;
  } finally {
    exportBusy.value = false;
  }
}

async function printConversation() {
  exportMenuOpen.value = false;
  if (
    detail.value &&
    (windowStart.value > 0 || windowEnd.value < totalMessages.value)
  ) {
    windowStart.value = 0;
    windowEnd.value = totalMessages.value;
    await nextTick();
  }
  window.print();
}

const VIEWPORT_ANCHOR_TOP = 124;

function lockProgrammaticTurn(turnNumber: number, durationMs = 520) {
  activeTurn.value = turnNumber;
  isProgrammaticScroll = true;
  pinnedAfterJump = true;
  pinnedScrollY = getAppScrollTop();
  if (programmaticScrollTimer) clearTimeout(programmaticScrollTimer);
  programmaticScrollTimer = setTimeout(() => {
    isProgrammaticScroll = false;
    pinnedScrollY = getAppScrollTop();
    lastDockScrollTop = pinnedScrollY;
    dockScrollDelta = 0;
    programmaticScrollTimer = null;
  }, durationMs);
}

function unlockManualScroll() {
  isProgrammaticScroll = false;
  pinnedAfterJump = false;
  if (programmaticScrollTimer) {
    clearTimeout(programmaticScrollTimer);
    programmaticScrollTimer = null;
  }
}

function syncActiveTurnFromViewport() {
  if (isProgrammaticScroll || !detail.value) return;
  if (pinnedAfterJump) {
    if (Math.abs(getAppScrollTop() - pinnedScrollY) <= 24) return;
    pinnedAfterJump = false;
  }
  const cards = document.querySelectorAll<HTMLElement>(".chat-turn-card[data-turn]");
  if (cards.length === 0) return;

  let currentTurn = Number(cards[0].dataset.turn || 0);
  for (const card of cards) {
    const turn = Number(card.dataset.turn || 0);
    if (!turn) continue;
    if (card.getBoundingClientRect().top <= VIEWPORT_ANCHOR_TOP) {
      currentTurn = turn;
    } else {
      break;
    }
  }
  if (currentTurn > 0) {
    activeTurn.value = currentTurn;
  }
}

function syncScrollEdgeState() {
  const top = getAppScrollTop();
  const vh = getAppViewportHeight();
  const sh = getAppScrollHeight();
  isAtTop.value = windowStart.value === 0 && top <= 120;
  canScrollVertically.value =
    windowStart.value > 0 || hiddenLaterCount.value > 0 || sh > vh + 32;
}

function resetDockVisibility() {
  dockHidden.value = false;
  lastDockScrollTop = getAppScrollTop();
  dockScrollDelta = 0;
}

function onDockFocusOut(event: FocusEvent) {
  if (!floatingRef.value?.contains(event.relatedTarget as Node | null)) {
    dockFocused.value = false;
  }
}

function syncDockVisibility() {
  const top = getAppScrollTop();
  const vh = getAppViewportHeight();
  const sh = getAppScrollHeight();
  if (isProgrammaticScroll || isWindowUpdating) {
    lastDockScrollTop = top;
    dockScrollDelta = 0;
    return;
  }
  const nearTop = windowStart.value === 0 && top < 60;
  const nearBottom = hiddenLaterCount.value === 0 && sh - top - vh < 48;
  if (dockPinnedVisible.value || nearTop || nearBottom) {
    dockHidden.value = false;
    lastDockScrollTop = top;
    dockScrollDelta = 0;
    return;
  }
  const delta = top - lastDockScrollTop;
  lastDockScrollTop = top;
  if (delta === 0) return;
  if ((delta > 0 && dockScrollDelta < 0) || (delta < 0 && dockScrollDelta > 0)) {
    dockScrollDelta = 0;
  }
  dockScrollDelta += delta;
  if (dockScrollDelta >= 28) {
    dockHidden.value = true;
    dockScrollDelta = 0;
  } else if (dockScrollDelta <= -16) {
    dockHidden.value = false;
    dockScrollDelta = 0;
  }
}

function measureTitleOverflow() {
  const el = titleHeadingRef.value;
  if (!el) {
    titleOverflows.value = false;
    return;
  }
  if (!titleExpanded.value) {
    titleOverflows.value = el.scrollWidth > el.clientWidth + 1;
  }
}

function attachTitleObserver() {
  titleResizeObserver?.disconnect();
  titleResizeObserver = null;
  if (typeof ResizeObserver === "undefined" || !titleHeadingRef.value) return;
  titleResizeObserver = new ResizeObserver(() => {
    measureTitleOverflow();
  });
  titleResizeObserver.observe(titleHeadingRef.value);
  measureTitleOverflow();
}

function toggleTitleExpanded() {
  titleExpanded.value = !titleExpanded.value;
  if (!titleExpanded.value) {
    void nextTick(measureTitleOverflow);
  }
}

function onViewportScroll() {
  if (scrollRafId !== null) return;
  scrollRafId = requestAnimationFrame(() => {
    scrollRafId = null;
    syncScrollEdgeState();
    syncDockVisibility();
    syncActiveTurnFromViewport();
  });
}

function onCapturedScroll(event: Event) {
  const mainEl = getAppScrollEl();
  if (event.target === mainEl || event.target === document) {
    onViewportScroll();
  }
}

function observeBottomSentinel() {
  bottomObserver?.disconnect();
  bottomObserver = null;
  if (typeof IntersectionObserver === "undefined") return;
  if (!bottomSentinelRef.value || hiddenLaterCount.value === 0) return;

  bottomObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        void loadLater();
      }
    },
    { root: getAppScrollEl(), rootMargin: "850px 0px", threshold: 0 },
  );
  bottomObserver.observe(bottomSentinelRef.value);
}

async function refreshObservers() {
  await nextTick();
  if (unmounted) return;
  observeBottomSentinel();
  syncScrollEdgeState();
  scheduleRaf(syncScrollEdgeState);
}

async function loadEarlier() {
  if (!detail.value || windowStart.value <= 0 || isWindowUpdating) return;
  isWindowUpdating = true;
  const anchorCard = document.querySelector<HTMLElement>(".chat-turn-card");
  const prevTop = anchorCard?.getBoundingClientRect().top ?? 0;
  windowStart.value = Math.max(0, windowStart.value - LOAD_STEP);
  await nextTick();
  if (anchorCard) {
    const delta = anchorCard.getBoundingClientRect().top - prevTop;
    if (Math.abs(delta) > 0.5) {
      scrollAppBy(0, delta);
    }
  }
  observeBottomSentinel();
  isWindowUpdating = false;
}

async function loadLater() {
  if (!detail.value || windowEnd.value >= totalMessages.value || isWindowUpdating)
    return;
  isWindowUpdating = true;
  windowEnd.value = Math.min(totalMessages.value, windowEnd.value + LOAD_STEP);
  await refreshObservers();
  isWindowUpdating = false;
}

async function jumpToStart() {
  if (!detail.value) return;
  isAtTop.value = true;
  const firstTurn = detail.value.messages[0]?.turnNumber ?? 1;
  windowStart.value = 0;
  windowEnd.value = Math.min(totalMessages.value, INITIAL_WINDOW);
  await refreshObservers();
  if (getAppScrollTop() > getAppViewportHeight() * 2) {
    lockProgrammaticTurn(firstTurn, 180);
    scrollAppTo({ top: 0, behavior: "auto" });
  } else {
    lockProgrammaticTurn(firstTurn, 650);
    scrollAppTo({ top: 0, behavior: "smooth" });
  }
  isAtTop.value = true;
}

async function jumpToEnd() {
  hasUpdates.value = false;
  if (!detail.value) return;
  isAtTop.value = false;
  tocOpen.value = false;
  const total = totalMessages.value;
  const wasCrossed = windowEnd.value < total;
  windowEnd.value = total;
  windowStart.value = Math.max(0, total - INITIAL_WINDOW);
  await refreshObservers();
  isAtTop.value = false;
  const lastMsg = detail.value.messages[total - 1];
  if (lastMsg) {
    const target = document.getElementById(`turn-${lastMsg.id}`);
    const vh = getAppViewportHeight();
    const dist = target ? Math.abs(target.getBoundingClientRect().bottom - vh) : 0;
    if (wasCrossed || dist > vh * 2) {
      lockProgrammaticTurn(lastMsg.turnNumber, 180);
      scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
      scheduleRaf(() => {
        scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
        pinnedScrollY = getAppScrollTop();
        isAtTop.value = false;
      });
    } else {
      lockProgrammaticTurn(lastMsg.turnNumber, 650);
      target?.scrollIntoView({ behavior: "smooth", block: "end" });
      isAtTop.value = false;
    }
  }
}

function pulseHighlight(rawId: string) {
  highlightedMessageId.value = rawId;
  if (highlightTimer) clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => {
    highlightedMessageId.value = "";
  }, 2600);
}

async function scrollToTurn(id: string, turnNumber: number) {
  if (!detail.value) return;
  tocOpen.value = false;
  resumePrompt.value = null;

  const idx = detail.value.messages.findIndex((m) => m.id === id);
  const crossedWindow =
    idx >= 0 && (idx < windowStart.value || idx >= windowEnd.value);

  if (crossedWindow) {
    windowStart.value = Math.max(0, idx - JUMP_BEFORE);
    windowEnd.value = Math.min(totalMessages.value, idx + JUMP_AFTER);
    await refreshObservers();
  }

  const target = document.getElementById(`turn-${id}`);
  if (target) {
    const vh = getAppViewportHeight();
    const dist = Math.abs(target.getBoundingClientRect().top - 88);
    if (crossedWindow || dist > vh * 2) {
      lockProgrammaticTurn(turnNumber, 180);
      target.scrollIntoView({ behavior: "auto", block: "start" });
      scheduleRaf(() => {
        target.scrollIntoView({ behavior: "auto", block: "start" });
        pinnedScrollY = getAppScrollTop();
      });
    } else {
      lockProgrammaticTurn(turnNumber, 650);
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    pulseHighlight(id);
  } else {
    lockProgrammaticTurn(turnNumber, 180);
  }
}

function handleTocEnter() {
  const q = tocQuery.value.trim();
  if (!q) return;
  if (/^\d+$/.test(q)) {
    const num = Number(q);
    const exact = userTurns.value.find((t) => t.turnNumber === num);
    if (exact) {
      void scrollToTurn(exact.id, exact.turnNumber);
      return;
    }
  }
  if (filteredUserTurns.value.length > 0) {
    const first = filteredUserTurns.value[0];
    void scrollToTurn(first.id, first.turnNumber);
  }
}

async function toggleTocPopover() {
  tocOpen.value = !tocOpen.value;
  if (tocOpen.value) {
    composerOpen.value = false;
    viewMenuOpen.value = false;
    tocQuery.value = "";
    await nextTick();
    tocInputRef.value?.focus({ preventScroll: true });
    const listEl = tocListRef.value;
    const activeEl = listEl?.querySelector<HTMLElement>(
      ".reader-toc-link.is-active",
    );
    if (listEl && activeEl) {
      listEl.scrollTop = Math.max(
        0,
        activeEl.offsetTop - listEl.clientHeight / 2 + activeEl.clientHeight / 2,
      );
    }
  }
}

function findTargetIndex(): { idx: number; id: string } | null {
  if (!detail.value) return null;
  const msgId = typeof route.query.msg === "string" ? route.query.msg : "";
  const turnQuery =
    typeof route.query.turn === "string" ? Number(route.query.turn) : 0;

  if (msgId) {
    const idx = detail.value.messages.findIndex((m) => m.id === msgId);
    if (idx >= 0) return { idx, id: msgId };
  }
  if (turnQuery > 0) {
    const idx = detail.value.messages.findIndex(
      (m) => m.turnNumber === turnQuery,
    );
    if (idx >= 0) return { idx, id: detail.value.messages[idx].id };
  }
  return null;
}

async function scrollToQueryTarget() {
  const found = findTargetIndex();
  if (!found || !detail.value) return;

  const total = totalMessages.value;
  const crossedWindow =
    found.idx < windowStart.value || found.idx >= windowEnd.value;
  if (crossedWindow) {
    windowStart.value = Math.max(0, found.idx - JUMP_BEFORE);
    windowEnd.value = Math.min(total, found.idx + JUMP_AFTER);
    await refreshObservers();
  }
  const targetEl = document.getElementById(`turn-${found.id}`);
  if (targetEl) {
    const targetTurn = detail.value.messages[found.idx].turnNumber;
    const vh = getAppViewportHeight();
    const dist = Math.abs(targetEl.getBoundingClientRect().top - 88);
    if (crossedWindow || dist > vh * 2) {
      lockProgrammaticTurn(targetTurn, 180);
      targetEl.scrollIntoView({ behavior: "auto", block: "start" });
      scheduleRaf(() => {
        targetEl.scrollIntoView({ behavior: "auto", block: "start" });
        pinnedScrollY = getAppScrollTop();
      });
    } else {
      lockProgrammaticTurn(targetTurn, 650);
      targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    pulseHighlight(found.id);
  }
}

function toggleViewMenu() {
  viewMenuOpen.value = !viewMenuOpen.value;
  if (viewMenuOpen.value) {
    tocOpen.value = false;
    composerOpen.value = false;
  }
}

async function loadConversation() {
  const id = conversationId.value;
  if (!id) return;
  const reqSeq = ++loadSeq;
  moreMenuOpen.value = false;
  splitMenuOpen.value = false;
  viewMenuOpen.value = false;
  openTailMenuId.value = null;
  hasUpdates.value = false;
  resetDockVisibility();
  detail.value = null;
  detailAbortController?.abort();
  const controller = new AbortController();
  detailAbortController = controller;

  loading.value = true;
  error.value = "";
  exportError.value = "";
  tocOpen.value = false;
  composerOpen.value = false;
  sysInstOpen.value = false;
  titleExpanded.value = false;
  titleOverflows.value = false;
  tocQuery.value = "";
  forceThoughtExpanded.value = null;
  forceToolsExpanded.value = null;
  resumePrompt.value = null;
  activeTurn.value = 1;

  try {
    await sources.loadStatus();
    if (isLocalAssistant.value) {
      void sources.loadMailbox();
    }
    if (unmounted || reqSeq !== loadSeq) return;
    const loaded = await sources.loadDetail(
      sourceId.value,
      id,
      false,
      controller.signal,
    );
    if (unmounted || reqSeq !== loadSeq) return;

    detail.value = loaded;
    activeTurn.value = loaded.messages[0]?.turnNumber ?? 1;
    unlockManualScroll();
    const siteTitle = activePlugin.value?.title || "会话漫游机";
    document.title = `${loaded.title} ${siteTitle}`;

    const total = loaded.messages.length;
    const found = findTargetIndex();
    const entryPos = theme.entryPosition.value;
    const openAtBottom =
      !found &&
      total > 0 &&
      (entryPos === "bottom" || (entryPos === "smart" && isLocalAssistant.value));

    if (found) {
      windowStart.value = Math.max(0, found.idx - JUMP_BEFORE);
      windowEnd.value = Math.min(total, found.idx + JUMP_AFTER);
    } else if (openAtBottom) {
      windowStart.value = Math.max(0, total - INITIAL_WINDOW);
      windowEnd.value = total;
      const lastTurn =
        loaded.messages[total - 1]?.turnNumber ?? loaded.stats.turnCount ?? 1;
      activeTurn.value = Math.max(1, lastTurn);
    } else {
      windowStart.value = 0;
      windowEnd.value = Math.min(total, INITIAL_WINDOW);
      scrollAppTo({ top: 0, behavior: "auto" });
      const saved = getReadingProgressForSource(sourceId.value, id);
      if (
        saved &&
        saved.turnNumber > 2 &&
        saved.turnNumber <= loaded.stats.turnCount
      ) {
        resumePrompt.value = saved;
      }
    }

    await refreshObservers();
    if (unmounted || reqSeq !== loadSeq) return;
    if (found) {
      await scrollToQueryTarget();
    } else if (openAtBottom) {
      const lastTurn =
        loaded.messages[total - 1]?.turnNumber ?? loaded.stats.turnCount ?? 1;
      lockProgrammaticTurn(Math.max(1, lastTurn), 220);
      scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
      scheduleRaf(() => {
        if (unmounted || reqSeq !== loadSeq) return;
        scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
        pinnedScrollY = getAppScrollTop();
        lastDockScrollTop = pinnedScrollY;
        dockScrollDelta = 0;
        dockHidden.value = false;
      });
    }
  } catch (err) {
    if (unmounted || controller.signal.aborted || reqSeq !== loadSeq) return;
    error.value = err instanceof Error ? err.message : "读取对话详情失败";
  } finally {
    if (!unmounted && reqSeq === loadSeq) {
      loading.value = false;
    }
  }
}

function scrollToTop() {
  tocOpen.value = false;
  isAtTop.value = true;
  if (windowStart.value > 0) {
    void jumpToStart();
  } else {
    const firstTurn = detail.value?.messages[0]?.turnNumber ?? 1;
    const far = getAppScrollTop() > getAppViewportHeight() * 2;
    lockProgrammaticTurn(firstTurn, far ? 180 : 650);
    scrollAppTo({ top: 0, behavior: far ? "auto" : "smooth" });
  }
}

function handleEdgeJump() {
  if (isAtTop.value) {
    void jumpToEnd();
  } else {
    scrollToTop();
  }
}

async function refreshConversationNow() {
  const id = conversationId.value;
  if (!id || !isLocalAssistant.value || manualRefreshing.value) return;
  const startSeq = loadSeq;
  manualRefreshing.value = true;
  const wasAtTail =
    hiddenLaterCount.value === 0 &&
    getAppScrollHeight() - getAppScrollTop() - getAppViewportHeight() < 120;
  try {
    void sources.loadMailbox();
    const fresh = await sources.loadDetail(sourceId.value, id, true);
    if (unmounted || startSeq !== loadSeq || conversationId.value !== id) return;
    const prevTotal = totalMessages.value;
    detail.value = fresh;
    const nextTotal = fresh.messages.length;
    if (wasAtTail) {
      windowEnd.value = nextTotal;
      windowStart.value = Math.min(
        windowStart.value,
        Math.max(0, nextTotal - INITIAL_WINDOW),
      );
      activeTurn.value = totalTurns.value;
      hasUpdates.value = false;
      await refreshObservers();
      if (unmounted || startSeq !== loadSeq || conversationId.value !== id) return;
      scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
      syncScrollEdgeState();
    } else {
      windowStart.value = Math.min(windowStart.value, Math.max(0, nextTotal - 1));
      windowEnd.value = Math.min(
        Math.max(windowEnd.value, INITIAL_WINDOW),
        nextTotal,
      );
      if (nextTotal > prevTotal) {
        hasUpdates.value = true;
      }
      await refreshObservers();
    }
  } catch {
    // ignore transient disk read contention
  } finally {
    manualRefreshing.value = false;
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (
    tocOpen.value &&
    floatingRef.value &&
    target &&
    !floatingRef.value.contains(target)
  ) {
    tocOpen.value = false;
  }
  const hasChildDialog =
    refPickerOpen.value ||
    previewState.value.open ||
    restartConfirm.value.open ||
    settingsOpen.value ||
    autoCollabOpen.value;
  if (
    composerOpen.value &&
    !hasChildDialog &&
    floatingRef.value &&
    target &&
    !floatingRef.value.contains(target) &&
    !(target instanceof Element && target.closest(".reader-composer-trigger"))
  ) {
    composerOpen.value = false;
  }
  if (
    viewMenuOpen.value &&
    viewAnchorRef.value &&
    target &&
    !viewAnchorRef.value.contains(target)
  ) {
    viewMenuOpen.value = false;
  }
  if (
    exportMenuOpen.value &&
    exportAnchorRef.value &&
    target &&
    !exportAnchorRef.value.contains(target)
  ) {
    exportMenuOpen.value = false;
  }
  if (
    moreMenuOpen.value &&
    moreAnchorRef.value &&
    target &&
    !moreAnchorRef.value.contains(target)
  ) {
    moreMenuOpen.value = false;
  }
  if (
    splitMenuOpen.value &&
    splitAnchorRef.value &&
    target &&
    !splitAnchorRef.value.contains(target)
  ) {
    splitMenuOpen.value = false;
  }
  if (
    openTailMenuId.value &&
    target instanceof Element &&
    !target.closest(".tail-card-menu-wrap")
  ) {
    openTailMenuId.value = null;
  }
}

function syncDefaultSendMode() {
  if (userPickedSendMode.value) return;
  if (isConversationRunning.value || isCurrentStandby.value) {
    selectedSendMode.value = "auto";
  } else if (canCliRunNow.value) {
    selectedSendMode.value = "now";
  } else {
    selectedSendMode.value = "next";
  }
}

watch(
  () => detail.value?.id,
  () => {
    userPickedSendMode.value = false;
    liveStandbyWaiting.value = false;
    clearComposerFeedback();
    syncDefaultSendMode();
  },
);

watch(composerNotice, (val) => {
  if (composerNoticeTimer) {
    clearTimeout(composerNoticeTimer);
    composerNoticeTimer = null;
  }
  if (val) {
    composerNoticeTimer = setTimeout(() => {
      composerNotice.value = "";
      composerNoticeTimer = null;
    }, 5000);
  }
});

watch(
  [titleHeadingRef, () => detail.value?.title],
  () => {
    void nextTick(attachTitleObserver);
  },
  { immediate: true },
);

watch(composerInput, () => {
  void nextTick(syncComposerTextareaHeight);
});

watch(composerOpen, (isOpen) => {
  stopComposerPoll();
  clearComposerFeedback();
  if (isOpen) {
    void sources.loadMailbox();
    composerPollTimer = setInterval(() => {
      if (!document.hidden) void sources.loadMailbox();
    }, 3000);
  }
});

watch(dockPinnedVisible, (pinned) => {
  if (pinned) {
    dockHidden.value = false;
    dockScrollDelta = 0;
  }
});

watch(
  [isConversationRunning, isCurrentStandby, canCliRunNow],
  () => {
    syncDefaultSendMode();
  },
  { immediate: true },
);

watch(
  [isLocalAssistant, sourceId, conversationId],
  ([enabled, source, id], _, cleanup) => {
    if (!enabled || !source || !id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    cleanup(() => {
      controller.abort();
      clearTimeout(timer);
    });
    async function poll() {
      const previous = detail.value;
      let nextDelay = 2500;
      try {
        if (!previous) {
          nextDelay = 600;
          return;
        }
        if (document.hidden) return;
        if (
          (tailPendingItems.value.length > 0 || isCurrentStandby.value) &&
          !composerOpen.value
        ) {
          void sources.loadMailbox();
        }
        const change = await fetchLiveUpdate(
          source,
          id,
          previous.liveCursor ?? "",
          controller.signal,
        );
        if (controller.signal.aborted || detail.value !== previous) return;
        liveStandbyWaiting.value = Boolean(change.standbyWaiting);
        if (
          !change.patch &&
          previous.activityState === change.activityState &&
          previous.lastActivityAt === change.lastActivityAt
        ) {
          return;
        }
        const atTail = hiddenLaterCount.value === 0;
        const follow =
          atTail &&
          getAppScrollHeight() - getAppScrollTop() - getAppViewportHeight() < 96;
        detail.value = sources.applyLiveUpdate(previous, change);
        if (!change.patch) return;
        const total = totalMessages.value;
        windowStart.value = Math.min(windowStart.value, Math.max(0, total - 1));
        windowEnd.value = atTail ? total : Math.min(windowEnd.value, total);
        if (follow) {
          activeTurn.value = totalTurns.value;
        }
        hasUpdates.value = !follow;
        await refreshObservers();
        if (follow && !controller.signal.aborted) {
          scrollAppTo({ top: getAppScrollHeight() });
        }
      } catch {
        nextDelay = 5000;
      } finally {
        if (!controller.signal.aborted) {
          timer = setTimeout(poll, nextDelay);
        }
      }
    }
    void poll();
  },
  { immediate: true },
);

watch([sourceId, conversationId], () => {
  void loadConversation();
});

watch(
  () => [route.query.msg, route.query.turn],
  async () => {
    if (!detail.value) return;
    await scrollToQueryTarget();
  },
);

watch(activeTurn, (turn) => {
  if (!detail.value || turn <= 2) return;
  if (progressTimer) clearTimeout(progressTimer);
  const currentKey = progressKey.value;
  const targetMsg = detail.value.messages.find(
    (m) => m.role === "user" && m.turnNumber === turn,
  );
  if (!targetMsg) return;
  progressTimer = setTimeout(() => {
    saveReadingProgress(currentKey, turn, targetMsg.id);
  }, 400);
});

function onKeyDown(event: KeyboardEvent) {
  if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) {
    unlockManualScroll();
  }
  if (event.key !== "Escape") return;
  const hasChildDialog =
    refPickerOpen.value ||
    previewState.value.open ||
    restartConfirm.value.open ||
    settingsOpen.value ||
    autoCollabOpen.value;
  if (hasChildDialog) return;
  if (splitMenuOpen.value) {
    splitMenuOpen.value = false;
    return;
  }
  if (viewMenuOpen.value) {
    viewMenuOpen.value = false;
    return;
  }
  if (composerOpen.value) {
    composerOpen.value = false;
    return;
  }
  if (tocOpen.value) {
    tocOpen.value = false;
  }
}

onMounted(() => {
  void loadConversation();
  document.addEventListener("pointerdown", onDocumentPointerDown);
  document.addEventListener("scroll", onCapturedScroll, {
    capture: true,
    passive: true,
  });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", onViewportScroll, { passive: true });
  window.addEventListener("wheel", unlockManualScroll, { passive: true });
  window.addEventListener("touchmove", unlockManualScroll, { passive: true });
});

onBeforeUnmount(() => {
  unmounted = true;
  loadSeq += 1;
  detailAbortController?.abort();
  bottomObserver?.disconnect();
  titleResizeObserver?.disconnect();
  if (scrollRafId !== null) cancelAnimationFrame(scrollRafId);
  for (const rafId of pendingRafIds) cancelAnimationFrame(rafId);
  pendingRafIds.clear();
  if (programmaticScrollTimer) clearTimeout(programmaticScrollTimer);
  if (highlightTimer) clearTimeout(highlightTimer);
  if (progressTimer) clearTimeout(progressTimer);
  if (composerNoticeTimer) clearTimeout(composerNoticeTimer);
  stopComposerPoll();
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  document.removeEventListener("scroll", onCapturedScroll, true);
  window.removeEventListener("keydown", onKeyDown);
  window.removeEventListener("resize", onViewportScroll);
  window.removeEventListener("wheel", unlockManualScroll);
  window.removeEventListener("touchmove", unlockManualScroll);
  document.title = "会话漫游机";
});
</script>

<template>
  <div class="reader-shell">
    <main class="reader-main">
      <div v-if="loading && !detail" class="loading-state">
        <div class="md3e-spinner" role="status" aria-label="加载对话" />
        <span>正在加载对话正文与公式排版...</span>
      </div>

      <div v-else-if="error && !detail" class="md3e-alert md3e-alert--error">
        <span style="display: inline-flex; align-items: center; gap: 8px">
          <AppIcon name="alert" :size="18" />
          <span>{{ error }}</span>
        </span>
        <div style="display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0">
          <button
            type="button"
            class="md3e-btn md3e-btn--tonal md3e-btn--sm"
            @click="loadConversation"
          >
            重试
          </button>
          <RouterLink :to="backRoute" class="md3e-btn md3e-btn--outlined md3e-btn--sm">
            返回总览
          </RouterLink>
        </div>
      </div>

      <template v-else-if="detail">
        <section class="md3e-card md3e-card--shape-xl reader-header-card">
          <!-- 第 1 行：单行省略标题 + 按需展开按钮 + 右侧操作组（追问 -> 导出 -> 无底纹 更多选项 ▾） -->
          <div class="reader-header-top">
            <div class="reader-title-group">
              <h1
                ref="titleHeadingRef"
                class="reader-title"
                :class="{ 'is-collapsed': !titleExpanded }"
                :style="titleExpanded ? 'flex: 1 1 0' : ''"
                :title="!titleExpanded && titleOverflows ? detail.title : undefined"
              >
                {{ detail.title }}
              </h1>
              <button
                v-if="titleOverflows || titleExpanded"
                type="button"
                class="md3e-icon-trigger reader-title-toggle"
                :class="{ 'is-open': titleExpanded }"
                :aria-expanded="titleExpanded"
                :aria-label="titleExpanded ? '收起完整标题' : '展开完整标题'"
                :title="titleExpanded ? '收起完整标题' : '展开完整标题'"
                @click="toggleTitleExpanded"
              >
                <AppIcon
                  name="chevron-down"
                  :size="20"
                  class="md3e-disclosure-chevron"
                  :style="titleExpanded ? 'transform: rotate(180deg)' : ''"
                />
              </button>
            </div>

            <div class="reader-header-actions">
              <button
                v-if="isLocalAssistant"
                type="button"
                class="md3e-btn md3e-btn--tonal md3e-btn--sm reader-composer-trigger"
                @click="openFloatingComposer"
              >
                <AppIcon name="send" :size="15" />
                <span>追问</span>
              </button>

              <div ref="exportAnchorRef" class="md3e-menu-anchor">
                <button
                  type="button"
                  class="md3e-btn md3e-btn--filled md3e-btn--sm"
                  :disabled="exportBusy"
                  :aria-expanded="exportMenuOpen"
                  aria-haspopup="menu"
                  @click="toggleExportMenu"
                >
                  <AppIcon name="download" :size="15" />
                  <span>{{ exportBusy ? "导出中…" : "导出" }}</span>
                </button>
                <Transition name="md3e-menu">
                  <div
                    v-if="exportMenuOpen"
                    class="md3e-menu-surface is-vue-transition"
                    style="right: 0; top: calc(100% + 6px); min-width: 248px"
                    role="menu"
                  >
                    <template
                      v-for="exporter in sources.exporters.value"
                      :key="exporter.id"
                    >
                      <button
                        type="button"
                        class="md3e-menu-item"
                        role="menuitem"
                        :disabled="exportBusy"
                        @click="executeExporter(exporter)"
                      >
                        <PluginIcon :plugin-id="exporter.id" :size="16" />
                        <span>{{ exporter.exporterSpec.label }}</span>
                      </button>
                      <button
                        v-for="opt in exporter.exporterSpec.options ?? []"
                        :key="`${exporter.id}:${opt.key}`"
                        type="button"
                        class="md3e-menu-item"
                        role="menuitemcheckbox"
                        :aria-checked="getExporterOption(exporter, opt)"
                        :disabled="exportBusy"
                        @click.stop="toggleExporterOption(exporter, opt)"
                      >
                        <AppIcon name="tune" :size="15" />
                        <span>{{ opt.label }}</span>
                        <AppIcon
                          v-if="getExporterOption(exporter, opt)"
                          name="check"
                          :size="15"
                          style="margin-inline-start: auto; color: var(--m3-primary)"
                        />
                      </button>
                      <div class="md3e-menu-divider" />
                    </template>
                    <template v-if="sources.exporters.value.length === 0">
                      <div class="md3e-menu-group">当前无已启用的导出格式插件</div>
                      <div class="md3e-menu-divider" />
                    </template>
                    <button
                      type="button"
                      class="md3e-menu-item"
                      role="menuitem"
                      @click="printConversation"
                    >
                      <AppIcon name="download" :size="15" />
                      <span>打印 / 另存为 PDF</span>
                    </button>
                    <button
                      type="button"
                      class="md3e-menu-item"
                      role="menuitem"
                      @click="exportMenuOpen = false; openPluginsDialog()"
                    >
                      <AppIcon name="puzzle" :size="15" />
                      <span>管理导出格式插件…</span>
                    </button>
                  </div>
                </Transition>
              </div>

              <div ref="moreAnchorRef" class="md3e-menu-anchor">
                <button
                  type="button"
                  class="reader-text-trigger"
                  :aria-expanded="moreMenuOpen"
                  aria-haspopup="menu"
                  @click="moreMenuOpen = !moreMenuOpen"
                >
                  <span>更多选项</span>
                  <AppIcon name="chevron-down" :size="15" />
                </button>
                <Transition name="md3e-menu">
                  <div
                    v-if="moreMenuOpen"
                    class="md3e-menu-surface is-vue-transition"
                    style="right: 0; top: calc(100% + 6px); min-width: 176px"
                    role="menu"
                  >
                    <a
                      v-if="detail.sourceUri && isLocalAssistant"
                      :href="detail.sourceUri"
                      class="md3e-menu-item"
                      style="text-decoration: none"
                      role="menuitem"
                      @click="moreMenuOpen = false"
                    >
                      <AppIcon name="external-link" :size="15" />
                      <span>{{ activePlugin?.capabilities.externalOpenLabel || "打开原会话" }}</span>
                    </a>
                    <button
                      type="button"
                      class="md3e-menu-item"
                      role="menuitem"
                      @click="toggleCurrentStar"
                    >
                      <AppIcon :name="detail.meta.starred ? 'star' : 'star-outline'" :size="15" />
                      <span>{{ detail.meta.starred ? "取消收藏" : "收藏" }}</span>
                    </button>
                    <button
                      type="button"
                      class="md3e-menu-item"
                      role="menuitem"
                      @click="openSettingsFromMore"
                    >
                      <AppIcon name="tune" :size="15" />
                      <span>参数与批注</span>
                    </button>
                  </div>
                </Transition>
              </div>
            </div>
          </div>

          <!-- 第 2 行：无底纹 MD3E 内联状态 + 最后更新时间戳 -->
          <div class="reader-meta-line">
            <template v-if="isLocalAssistant">
              <span
                class="reader-status-inline"
                :class="{ 'is-running': isConversationRunning || isCurrentStandby }"
              >
                <span v-if="isConversationRunning" class="md3e-loading-shape" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 2.2c1.1 0 1.8.9 2.3 1.9.4.7 1 1 1.8.8 1.1-.3 2.2-.1 2.9.6.7.7.9 1.8.6 2.9-.2.8.1 1.4.8 1.8 1 .5 1.9 1.2 1.9 2.3s-.9 1.8-1.9 2.3c-.7.4-1 1-.8 1.8.3 1.1.1 2.2-.6 2.9-.7.7-1.8.9-2.9.6-.8-.2-1.4.1-1.8.8-.5 1-1.2 1.9-2.3 1.9s-1.8-.9-2.3-1.9c-.4-.7-1-1-1.8-.8-1.1.3-2.2.1-2.9-.6-.7-.7-.9-1.8-.6-2.9.2-.8-.1-1.4-.8-1.8C2.9 13.8 2 13.1 2 12s.9-1.8 1.9-2.3c.7-.4 1-1 .8-1.8-.3-1.1-.1-2.2.6-2.9.7-.7 1.8-.9 2.9-.6.8.2 1.4-.1 1.8-.8C10.2 3.1 10.9 2.2 12 2.2z" />
                  </svg>
                </span>
                <AppIcon v-else-if="isCurrentStandby" name="sparkles" :size="16" />
                <AppIcon v-else name="check-circle" :size="16" />
                <span>{{ statusLabel }}</span>
              </span>
              <template v-if="!isConversationRunning && (isCurrentStandby || queuedStandbyItem)">
                <button
                  type="button"
                  class="reader-text-trigger"
                  @click="autoCollabOpen = true"
                >
                  {{ isCurrentStandby ? "查看状态" : "查看口令" }}
                </button>
                <button
                  type="button"
                  class="reader-text-trigger"
                  style="color: var(--m3-error)"
                  :disabled="composerBusy"
                  @click="stopCurrentStandby"
                >
                  {{ isCurrentStandby ? "结束待命" : "取消" }}
                </button>
              </template>
              <span v-if="lastUpdatedText" class="reader-meta-divider" />
            </template>
            <span v-if="lastUpdatedText" class="md3e-tabular">{{ lastUpdatedText }}</span>
          </div>

          <!-- 第 3 行：独立项目文件夹标签 + 路径底纹 -->
          <div
            v-if="exportError"
            class="md3e-alert md3e-alert--error"
            role="status"
          >
            <span class="md3e-alert-text">{{ exportError }}</span>
            <button
              type="button"
              class="md3e-alert-close"
              aria-label="关闭导出错误提示"
              @click="exportError = ''"
            >
              <AppIcon name="close" :size="15" />
            </button>
          </div>

          <div v-if="detail.cwd" class="reader-folder-row">
            <span class="reader-folder-label">
              <AppIcon name="folder" :size="15" />
              <span>项目文件夹</span>
            </span>
            <button
              type="button"
              class="reader-folder-path"
              :title="cwdCopied ? '已复制项目文件夹路径' : '点击复制项目文件夹路径'"
              @click="copyCwd"
            >
              <span>{{ detail.cwd }}</span>
              <AppIcon :name="cwdCopied ? 'check' : 'copy'" :size="13" />
            </button>
          </div>

          <div
            v-if="detail.gitBranch || detail.archived || (detail.threadKind && detail.threadKind !== 'user') || detail.clientChannel === 'cli'"
            class="reader-codex-meta-row"
          >
            <span
              v-if="detail.gitBranch"
              class="md3e-badge md3e-badge--tone-secondary md3e-badge--mono md3e-badge--shape-soft"
            >
              <AppIcon name="branch" :size="13" />
              {{ detail.gitBranch }}
            </span>
            <span
              v-if="detail.clientChannel === 'cli'"
              class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft"
            >
              <AppIcon name="terminal" :size="13" />
              {{ detail.clientChannelLabel || "CLI" }}
            </span>
            <span
              v-if="detail.archived"
              class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft"
            >
              <AppIcon name="archive" :size="13" />
              已归档
            </span>
            <span
              v-if="detail.threadKind && detail.threadKind !== 'user'"
              class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft"
            >
              {{
                detail.threadKindLabel ||
                (detail.threadKind === "guardian" ? "Guardian 审查" : "子代理会话")
              }}
            </span>
          </div>
          <div class="reader-stats-strip">
            <div class="reader-stat-cell">
              <span class="reader-stat-label">问答轮次</span>
              <span class="reader-stat-value md3e-tabular">
                {{ detail.stats.turnCount }}
              </span>
            </div>

            <div class="reader-stat-cell">
              <span class="reader-stat-label">Token 总量</span>
              <span class="reader-stat-value md3e-tabular">
                {{ detail.stats.totalTokens.toLocaleString() }}
              </span>
              <div
                v-if="detail.stats.userTokens > 0 || detail.stats.modelTokens > 0 || detail.stats.thoughtTokens > 0"
                class="token-split-bar"
                :title="`输入 ${detail.stats.userTokens.toLocaleString()}  回复 ${detail.stats.modelTokens.toLocaleString()}  思考 ${detail.stats.thoughtTokens.toLocaleString()}`"
              >
                <span
                  v-if="detail.stats.userTokens > 0"
                  class="token-split-seg token-split-seg--user"
                  :style="{ width: `${tokenDistribution.userPct}%` }"
                />
                <span
                  v-if="detail.stats.modelTokens > 0"
                  class="token-split-seg token-split-seg--model"
                  :style="{ width: `${tokenDistribution.modelPct}%` }"
                />
                <span
                  v-if="detail.stats.thoughtTokens > 0"
                  class="token-split-seg token-split-seg--thought"
                  :style="{ width: `${tokenDistribution.thoughtPct}%` }"
                />
              </div>
            </div>

            <div v-if="showToolStats" class="reader-stat-cell">
              <span class="reader-stat-label">工具操作</span>
              <span class="reader-stat-value md3e-tabular">
                {{ detail.stats.toolCallCount ?? 0 }}
              </span>
              <span class="reader-stat-sub md3e-tabular">
                {{ detail.segmentCount ?? 1 }} 个分段
              </span>
            </div>

            <div class="reader-stat-cell">
              <span class="reader-stat-label">思考覆盖</span>
              <span class="reader-stat-value md3e-tabular">
                {{ detail.stats.thoughtCount }} / {{ detail.stats.modelMessageCount }}
              </span>
              <span
                v-if="detail.stats.thoughtTokens > 0"
                class="reader-stat-sub md3e-tabular"
              >
                {{ tokenDistribution.thoughtShare }}% Token
              </span>
            </div>

            <div v-if="showGroundingStats" class="reader-stat-cell">
              <span class="reader-stat-label">联网溯源</span>
              <span class="reader-stat-value md3e-tabular">
                {{ detail.stats.groundingCount }}
              </span>
              <span
                v-if="detail.stats.attachmentCount > 0"
                class="reader-stat-sub md3e-tabular"
              >
                附件 {{ detail.stats.attachmentCount }}
              </span>
            </div>
          </div>

          <div v-if="detail.meta.tags.length > 0" class="reader-badges">
            <span
              v-for="tag in detail.meta.tags"
              :key="tag"
              class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft"
            >
              #{{ tag }}
            </span>
          </div>

          <div v-if="detail.meta.note" class="reader-note-banner">
            <strong>个人批注：</strong>{{ detail.meta.note }}
          </div>

          <div
            v-if="detail.systemInstruction"
            class="md3e-disclosure system-instruction-disclosure"
            :class="{ 'is-open': sysInstOpen }"
          >
            <button
              type="button"
              class="md3e-disclosure-summary"
              :aria-expanded="sysInstOpen"
              @click="sysInstOpen = !sysInstOpen"
            >
              <div class="md3e-disclosure-summary-title">
                <AppIcon name="info" :size="17" />
                <span>系统提示词</span>
                <span style="font-size: 12.5px; color: var(--m3-on-surface-variant); font-weight: 400">
                  {{ detail.systemInstruction.length }} 字符
                </span>
              </div>
              <AppIcon
                name="chevron-down"
                :size="18"
                class="md3e-disclosure-chevron"
              />
            </button>
            <div class="md3e-collapse" :class="{ 'is-open': sysInstOpen }">
              <div class="md3e-collapse-inner">
                <div class="md3e-disclosure-body" style="white-space: pre-wrap; font-size: 14px; line-height: 1.7">
                  {{ detail.systemInstruction }}
                </div>
              </div>
            </div>
          </div>
        </section>

        <div
          v-if="resumePrompt"
          class="md3e-alert md3e-alert--info resume-reading-bar"
        >
          <span>上次阅读到第 {{ resumePrompt.turnNumber }} 轮</span>
          <div style="display: inline-flex; align-items: center; gap: 6px">
            <button
              type="button"
              class="md3e-btn md3e-btn--filled md3e-btn--sm"
              @click="scrollToTurn(resumePrompt.messageId, resumePrompt.turnNumber)"
            >
              继续阅读
            </button>
            <button
              type="button"
              class="md3e-btn md3e-btn--icon md3e-btn--sm"
              aria-label="忽略提示"
              @click="resumePrompt = null"
            >
              <AppIcon name="close" :size="16" />
            </button>
          </div>
        </div>

        <div class="reader-stream">
          <div v-if="hiddenEarlierCount > 0" class="window-boundary-bar">
            <span class="md3e-tabular">上方还有 {{ hiddenEarlierCount }} 条消息未展开</span>
            <div style="display: inline-flex; gap: 8px; flex-wrap: wrap">
              <button
                type="button"
                class="md3e-btn md3e-btn--tonal md3e-btn--sm"
                @click="loadEarlier"
              >
                加载更早 {{ Math.min(LOAD_STEP, hiddenEarlierCount) }} 条
              </button>
              <button
                type="button"
                class="md3e-btn md3e-btn--text md3e-btn--sm"
                @click="jumpToStart"
              >
                回到第 1 轮
              </button>
            </div>
          </div>

          <ConversationMessage
            v-for="msg in visibleMessages"
            :key="msg.id"
            :message="msg"
            :force-thought-expanded="forceThoughtExpanded"
            :force-tools-expanded="forceToolsExpanded"
            :highlighted="highlightedMessageId === msg.id"
          />

          <div
            v-if="hiddenLaterCount > 0"
            ref="bottomSentinelRef"
            class="window-boundary-bar"
          >
            <span class="md3e-tabular">下方还有 {{ hiddenLaterCount }} 条消息，向下滚动自动加载</span>
            <div style="display: inline-flex; gap: 8px; flex-wrap: wrap">
              <button
                type="button"
                class="md3e-btn md3e-btn--tonal md3e-btn--sm"
                @click="loadLater"
              >
                加载后续 {{ Math.min(LOAD_STEP, hiddenLaterCount) }} 条
              </button>
              <button
                type="button"
                class="md3e-btn md3e-btn--text md3e-btn--sm"
                @click="jumpToEnd"
              >
                直达末尾
              </button>
            </div>
          </div>

          <!-- 静态归档提示 -->
          <div
            v-if="!isLocalAssistant"
            class="reader-tail-section md3e-card md3e-card--shape-lg"
            style="padding: 16px 20px; font-size: 13px; color: var(--m3-on-surface-variant)"
          >
            此对话为云盘下载的本地静态归档，不可直接续聊；可在本地编程助手对话底部的「+ 引用历史对话」中将其选为参考源。
          </div>
        </div>

        <div
          ref="floatingRef"
          class="reader-floating-wrap"
          @mouseenter="dockHovered = true"
          @mouseleave="dockHovered = false"
          @focusin="dockFocused = true"
          @focusout="onDockFocusOut"
        >
          <button v-if="hasUpdates" class="md3e-btn md3e-btn--filled md3e-btn--sm" @click="jumpToEnd">有新消息或工具更新，查看末尾</button>

          <!-- 悬浮续聊与待处理面板（MD3E 分段卡片组） -->
          <Transition name="md3e-popover">
            <div
              v-if="composerOpen && isLocalAssistant"
              class="reader-composer-popover"
              role="region"
              aria-label="继续当前对话"
            >
              <div class="md3e-seg-stack">
                <div
                  v-if="isCurrentStandby"
                  class="md3e-seg-pending md3e-seg-first"
                  style="padding: 10px 18px; display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px"
                >
                  <span style="display: inline-flex; align-items: center; gap: 6px; color: var(--m3-primary); font-weight: 600">
                    <AppIcon name="sparkles" :size="14" />
                    <span>当前会话正在原地待命接收中</span>
                  </span>
                  <button
                    type="button"
                    class="reader-text-trigger"
                    @click="autoCollabOpen = true"
                  >
                    管理待命
                  </button>
                </div>

                <div
                  v-if="tailPendingItems.length > 0"
                  class="md3e-seg-pending"
                  :class="isCurrentStandby ? 'md3e-seg-mid' : 'md3e-seg-first'"
                  style="padding: 10px 18px; display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px; flex-wrap: wrap"
                >
                  <span style="color: var(--m3-on-surface-variant)">
                    <strong style="color: var(--m3-on-surface)">当前会话任务 ({{ tailPendingItems.length }})</strong>
                    <template v-if="hiddenTailPendingCount > 0">
                      ，还有 {{ hiddenTailPendingCount }} 条未展开
                    </template>
                  </span>
                  <button
                    type="button"
                    class="reader-text-trigger"
                    @click="composerOpen = false; openGlobalQueueDialog()"
                  >
                    查看全局 ({{ sources.activeCollabCount.value }})
                  </button>
                </div>

                <PendingMailCard
                  v-for="item in visibleTailPendingItems"
                  :key="item.id"
                  :item="item"
                  scope="current"
                  :running="isTailItemRunning(item)"
                  :can-run-now="canCliRunNow"
                  :busy="composerBusy"
                  :menu-open="openTailMenuId === item.id"
                  :hint-text="tailHintFor(item)"
                  :source-uri="detail.sourceUri"
                  card-class="md3e-seg-pending md3e-seg-mid"
                  menu-wrap-class="tail-card-menu-wrap"
                  @toggle-menu="openTailMenuId = openTailMenuId === item.id ? null : item.id"
                  @preview="openReferencePreview('待发送任务全文', `${item.originLabel || '手动追加'} → ${detail.title}`, item.content, item.references ?? [])"
                  @preview-ref="(refItem) => openReferencePreview('参考对话内容预览', '以下内容附带 MCP 索引供目标助手按需读取', '', [refItem])"
                  @run="runTailItem(item)"
                  @retry-review="runTailItem(item, true)"
                  @resolve-review="(action) => resolveTailReview(item, action)"
                  @cancel="cancelTailItem(item)"
                  @copy="copyTailItem(item)"
                  @copy-pull="copyTailPullPrompt(item)"
                />

                <div
                  class="md3e-seg-composer"
                  :class="isCurrentStandby || tailPendingItems.length > 0 ? 'md3e-seg-last' : 'md3e-seg-single'"
                  style="padding: 18px 20px; display: grid; gap: 12px"
                >
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap">
                    <div style="display: inline-flex; align-items: center; gap: 8px">
                      <PluginIcon :plugin-id="sourceId" :size="17" />
                      <strong style="font-size: 14.5px">接着当前对话继续</strong>
                    </div>
                    <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap">
                      <button
                        type="button"
                        class="reader-text-trigger"
                        :disabled="composerBusy"
                        @click="autoCollabOpen = true"
                      >
                        <AppIcon name="sparkles" :size="15" />
                        <span>{{ isCurrentStandby ? "待命接收中" : "自动协作待命" }}</span>
                      </button>
                      <button
                        type="button"
                        class="md3e-btn md3e-btn--outlined md3e-btn--sm"
                        style="min-height: 32px; padding: 0 12px"
                        :disabled="composerBusy"
                        @click="refPickerOpen = true"
                      >
                        <AppIcon name="plus" :size="15" />
                        <span>引用历史对话</span>
                      </button>
                      <button
                        type="button"
                        class="md3e-icon-trigger"
                        aria-label="收起续聊面板"
                        @click="composerOpen = false; userPickedSendMode = false"
                      >
                        <AppIcon name="close" :size="17" />
                      </button>
                    </div>
                  </div>

                  <div v-if="!clientConnected" class="md3e-alert md3e-alert--error">
                    <span>当前对话所属助手尚未连接自动接收</span>
                    <button
                      type="button"
                      class="md3e-btn md3e-btn--filled md3e-btn--sm"
                      :disabled="composerBusy"
                      @click="connectCurrentClient"
                    >
                      一键连接
                    </button>
                  </div>

                  <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px">
                    <div
                      v-for="refItem in composerRefs"
                      :key="`${refItem.source}:${refItem.conversationId}`"
                      class="ref-chip-pill"
                    >
                      <button
                        type="button"
                        class="ref-chip-main"
                        @click="openReferencePreview('参考对话内容详情', '将与下方指令按混合传递方式合并', composerInput, [refItem])"
                      >
                        <PluginIcon :plugin-id="refItem.source" :size="14" />
                        <span>{{ refItem.title }} 第 {{ refItem.turns.join(", ") }} 轮</span>
                      </button>
                      <button
                        type="button"
                        class="ref-chip-remove"
                        aria-label="移除引用"
                        @click="removeComposerRef(refItem)"
                      >
                        ×
                      </button>
                    </div>
                    <span
                      v-if="composerRefs.length === 0"
                      style="font-size: 12.5px; color: var(--m3-on-surface-variant)"
                    >
                      未附加参考对话，可直接输入后续指令
                    </span>
                  </div>

                  <textarea
                    ref="composerTextareaRef"
                    v-model="composerInput"
                    rows="3"
                    class="md3e-textarea"
                    style="min-height: 80px; max-height: 176px; resize: none; overflow-y: hidden"
                    :disabled="composerBusy"
                    placeholder="输入希望当前助手继续执行的指令，或结合上方参考对话交代下一步任务…"
                    @input="syncComposerTextareaHeight"
                  />

                  <div
                    v-if="composerError || composerNotice"
                    role="status"
                    class="md3e-alert"
                    :class="composerError ? 'md3e-alert--error' : 'md3e-alert--info'"
                  >
                    <span class="md3e-alert-text">{{ composerError || composerNotice }}</span>
                    <button
                      type="button"
                      class="md3e-alert-close"
                      aria-label="关闭提示"
                      @click="clearComposerFeedback"
                    >
                      <AppIcon name="close" :size="15" />
                    </button>
                  </div>

                  <div style="display: flex; align-items: center; justify-content: flex-end; gap: 12px; flex-wrap: wrap">
                    <div ref="splitAnchorRef" class="md3e-split-wrap">
                      <button
                        type="button"
                        class="md3e-split-leading"
                        :disabled="composerBusy || (!composerInput.trim() && composerRefs.length === 0)"
                        @click="submitComposer()"
                      >
                        {{ activeSendOption.label }}
                      </button>
                      <button
                        type="button"
                        class="md3e-split-trailing"
                        :class="{ 'is-open': splitMenuOpen }"
                        :disabled="composerBusy"
                        aria-label="切换发送方式"
                        :aria-expanded="splitMenuOpen"
                        aria-haspopup="menu"
                        @click.stop="splitMenuOpen = !splitMenuOpen"
                      >
                        <span class="md3e-split-chevron">
                          <AppIcon name="chevron-down" :size="17" />
                        </span>
                      </button>

                      <Transition name="md3e-menu-up">
                        <div
                          v-if="splitMenuOpen"
                          class="md3e-menu-surface is-up is-vue-transition"
                          style="right: 0; min-width: 256px"
                          role="menu"
                        >
                          <div class="md3e-menu-group">选择发送方式</div>
                          <button
                            v-for="opt in sendOptions"
                            :key="opt.mode"
                            type="button"
                            class="md3e-menu-item"
                            style="justify-content: space-between"
                            :disabled="opt.disabled"
                            role="menuitem"
                            @click="selectedSendMode = opt.mode; userPickedSendMode = true; splitMenuOpen = false"
                          >
                            <div style="min-width: 0">
                              <div style="font-size: 13px; font-weight: 600">{{ opt.label }}</div>
                              <div style="font-size: 12px; color: var(--m3-on-surface-variant)">{{ opt.note }}</div>
                            </div>
                            <AppIcon
                              v-if="activeSendOption.mode === opt.mode"
                              name="check"
                              :size="16"
                              style="color: var(--m3-primary)"
                            />
                          </button>
                        </div>
                      </Transition>
                    </div>

                    <button
                      type="button"
                      class="reader-text-trigger"
                      :disabled="composerBusy"
                      @click="openReferencePreview('发送内容与参考源预览', '以下内容将发送给当前对话，其中参考对话附带 MCP 索引供按需读取完整正文', composerInput, composerRefs)"
                    >
                      <AppIcon name="eye" :size="16" />
                      <span>查看完整预览</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </Transition>

          <Transition name="md3e-popover">
            <nav
              v-if="tocOpen && userTurns.length > 0"
              aria-label="提问轮次目录"
              class="reader-toc-popover"
            >
              <div class="reader-toc-header">
                <input
                  ref="tocInputRef"
                  v-model="tocQuery"
                  type="search"
                  class="md3e-input md3e-input--pill reader-toc-input"
                  placeholder="筛选或输入轮次号回车..."
                  @keydown.enter.prevent="handleTocEnter"
                />
              </div>

              <ul ref="tocListRef" class="reader-toc-list">
                <li v-for="t in filteredUserTurns" :key="t.id">
                  <button
                    type="button"
                    class="reader-toc-link"
                    :class="{ 'is-active': activeTurn === t.turnNumber }"
                    @click="scrollToTurn(t.id, t.turnNumber)"
                  >
                    <span class="reader-toc-num">#{{ t.turnNumber }}</span>
                    <span class="reader-toc-text">{{ t.summary }}</span>
                  </button>
                </li>
                <li
                  v-if="filteredUserTurns.length === 0"
                  class="reader-toc-empty"
                >
                  无匹配轮次
                </li>
              </ul>
            </nav>
          </Transition>

          <div class="reader-floating-dock" :class="{ 'is-dock-hidden': isDockHidden }">
            <div
              role="toolbar"
              aria-label="阅读悬浮工具栏"
              class="reader-floating-toolbar"
            >
              <button
                type="button"
                class="md3e-btn md3e-btn--text md3e-btn--tone-neutral md3e-btn--sm"
                :class="{ 'is-active': tocOpen }"
                :disabled="userTurns.length === 0"
                @click="toggleTocPopover"
              >
                <AppIcon name="list" :size="16" />
                <span class="md3e-tabular">轮次 ({{ activeTurn }}/{{ totalTurns }})</span>
              </button>

              <div
                ref="viewAnchorRef"
                class="md3e-menu-anchor"
              >
                <button
                  type="button"
                  class="md3e-btn md3e-btn--text md3e-btn--tone-neutral md3e-btn--sm"
                  :class="{ 'is-active': viewMenuOpen }"
                  :aria-expanded="viewMenuOpen"
                  aria-haspopup="menu"
                  @click.stop="toggleViewMenu"
                >
                  <AppIcon name="eye" :size="16" />
                  <span>显示</span>
                  <AppIcon name="chevron-down" :size="14" />
                </button>
                <Transition name="md3e-menu-up-contained">
                  <div v-if="viewMenuOpen" class="md3e-menu-pos-up-center">
                    <div
                      class="md3e-menu-surface is-contained is-vue-transition"
                      style="min-width: 224px"
                      role="menu"
                    >
                      <button
                        type="button"
                        class="md3e-menu-item"
                        role="menuitemcheckbox"
                        :aria-checked="theme.renderUserMarkdown.value"
                        @click="theme.setRenderUserMarkdown(!theme.renderUserMarkdown.value); viewMenuOpen = false"
                      >
                        <AppIcon name="document" :size="16" />
                        <span>用户消息 Markdown</span>
                        <AppIcon
                          v-if="theme.renderUserMarkdown.value"
                          name="check"
                          :size="16"
                          style="margin-inline-start: auto; color: var(--m3-primary)"
                        />
                      </button>
                      <button
                        v-if="hasToolCalls"
                        type="button"
                        class="md3e-menu-item"
                        role="menuitem"
                        @click="toggleAllTools(); viewMenuOpen = false"
                      >
                        <AppIcon name="terminal" :size="16" />
                        <span>{{ allToolsOpen ? "折叠全部工具操作" : "展开全部工具操作" }}</span>
                      </button>
                      <button
                        v-if="hasThoughts"
                        type="button"
                        class="md3e-menu-item"
                        role="menuitem"
                        @click="toggleAllThoughts(); viewMenuOpen = false"
                      >
                        <AppIcon
                          :name="allThoughtsOpen ? 'unfold-less' : 'unfold-more'"
                          :size="16"
                        />
                        <span>{{ allThoughtsOpen ? "折叠全部思考过程" : "展开全部思考过程" }}</span>
                      </button>
                    </div>
                  </div>
                </Transition>
              </div>

              <button
                v-if="canScrollVertically && !(isAtTop && hasUpdates)"
                type="button"
                class="md3e-btn md3e-btn--text md3e-btn--tone-neutral md3e-btn--sm reader-toolbar-icon-btn"
                :aria-label="isAtTop ? '回到底部' : '回到顶部'"
                @click="handleEdgeJump"
              >
                <AppIcon :name="isAtTop ? 'arrow-down' : 'arrow-up'" :size="16" />
                <span class="reader-toolbar-tooltip" role="tooltip">
                  {{ isAtTop ? "回到底部" : "回到顶部" }}
                </span>
              </button>

              <button
                v-if="isLocalAssistant"
                type="button"
                class="md3e-btn md3e-btn--text md3e-btn--tone-neutral md3e-btn--sm reader-toolbar-icon-btn"
                :class="{ 'is-spinning': manualRefreshing }"
                :disabled="manualRefreshing"
                aria-label="刷新对话"
                @click="refreshConversationNow"
              >
                <AppIcon name="refresh" :size="16" class="reader-refresh-icon" />
                <span class="reader-toolbar-tooltip" role="tooltip">
                  {{ manualRefreshing ? "正在刷新" : "刷新对话" }}
                </span>
              </button>
            </div>

            <button
              v-if="isLocalAssistant"
              type="button"
              class="reader-floating-fab reader-composer-trigger"
              :class="{ 'is-active': composerOpen }"
              @click="toggleFloatingComposer"
            >
              <AppIcon name="send" :size="16" />
              <span>追问</span>
              <span v-if="tailPendingItems.length > 0" class="reader-fab-badge">
                {{ tailPendingItems.length }}
              </span>
            </button>
          </div>
        </div>

        <ReferencePickerDialog
          :open="refPickerOpen"
          :initial-references="composerRefs"
          :exclude-source="detail.source"
          :exclude-id="detail.id"
          @close="refPickerOpen = false"
          @confirm="(refs) => { composerRefs = refs; refPickerOpen = false; }"
        />
        <MessagePreviewDialog
          :open="previewState.open"
          :title="previewState.title"
          :subtitle="previewState.subtitle"
          :instruction-text="previewState.instructionText"
          :references="previewState.references"
          @close="previewState.open = false"
        />
        <RestartConfirmDialog
          :open="restartConfirm.open"
          :action-label="restartConfirm.actionLabel"
          :probe="restartConfirm.probe"
          @cancel="restartConfirm.open = false; restartConfirm.run = null"
          @confirm="confirmRestartAction"
        />
        <RunSettingsDialog
          :open="settingsOpen"
          :detail="detail"
          @close="settingsOpen = false"
        />
        <AutoCollabDialog
          v-if="isLocalAssistant"
          :open="autoCollabOpen"
          :current-source="(sourceId as Harness)"
          :current-conversation-id="detail.id"
          :current-title="detail.title"
          :current-cwd="detail.cwd"
          :current-source-uri="detail.sourceUri"
          :current-client-channel="detail.clientChannel"
          :current-running="isConversationRunning"
          @close="autoCollabOpen = false"
          @started="void sources.loadMailbox()"
        />
      </template>
    </main>
  </div>
</template>
