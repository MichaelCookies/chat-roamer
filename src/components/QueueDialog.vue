<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { isMailNeedsReview, isPendingMail } from "../../shared/mail-status";
import type { ContextMail, Harness, MailReference, MailTargetProgress, StandbySessionInfo } from "../../shared/types";
import type { CreateConversationDraft } from "./collab/types";
import { mergeAndRunMailbox, probeMailboxPeer, resetMailboxTaskHops, resolveMailboxReview, updateMailbox } from "../lib/api";
import { buildPullPromptText } from "../lib/format";
import { formatMailOriginLabel, formatTargetProgressSummary, resolveMailTargetTitle } from "../lib/mail-display";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import { UiAlert, UiAvatar, UiButton, UiCard, UiDialog, UiIcon, UiSegmented } from "./ui";
import MessagePreviewDialog from "./MessagePreviewDialog.vue";
import PendingMailCard from "./PendingMailCard.vue";
import StopTaskConfirmDialog from "./StopTaskConfirmDialog.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const router = useRouter();
const sources = useSourcesStore();
const openCreateWithDraft = inject<(draft: CreateConversationDraft) => void>(
  "openCreateWithDraft",
  () => {},
);

const tab = ref<"pending" | "history">("pending");
const busy = ref(false);
const runningIds = ref<Set<string>>(new Set());
const errorMsg = ref("");
const noticeMsg = ref("");
const confirmingStandbyKey = ref("");
const stopConfirmItem = ref<ContextMail | null>(null);
const stopConfirmError = ref("");
const clearHistoryConfirmOpen = ref(false);
const probeSummaries = ref<Record<string, string>>({});
const probingIds = ref<Set<string>>(new Set());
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

let pollTimer: ReturnType<typeof setInterval> | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

function clearFeedback() {
  errorMsg.value = "";
  noticeMsg.value = "";
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

watch(noticeMsg, (val) => {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  if (val) {
    noticeTimer = setTimeout(() => {
      noticeMsg.value = "";
      noticeTimer = null;
    }, 5000);
  }
});

watch(
  () => props.open,
  (isOpen) => {
    stopPolling();
    confirmingStandbyKey.value = "";
    if (isOpen) {
      clearFeedback();
      void sources.loadMailbox();
      pollTimer = setInterval(() => {
        if (!document.hidden) void sources.loadMailbox();
      }, 3000);
    } else if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
  },
  { immediate: true },
);

watch(tab, () => {
  confirmingStandbyKey.value = "";
});

onBeforeUnmount(() => {
  stopPolling();
  if (noticeTimer) clearTimeout(noticeTimer);
});

const allItems = computed(() => sources.state.mailboxView?.items ?? []);
const standbySessions = computed<StandbySessionInfo[]>(
  () => sources.state.mailboxView?.standbySessions ?? [],
);
const cliStatus = computed(() => sources.state.mailboxView?.cli);

function standbyKey(session: StandbySessionInfo): string {
  return `${session.source}:${session.conversationId || session.cwd || ""}`;
}

async function stopActiveStandby(session: StandbySessionInfo) {
  const key = standbyKey(session);
  if (confirmingStandbyKey.value !== key) {
    confirmingStandbyKey.value = key;
    return;
  }
  confirmingStandbyKey.value = "";
  busy.value = true;
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    await sources.stopStandby({
      targetSource: session.source,
      targetConversationId: session.conversationId,
      targetCwd: session.cwd,
    });
    noticeMsg.value = "已停止原地待命，不影响其他后台任务。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

function standbyTargetTitle(session: StandbySessionInfo): string {
  if (session.conversationId) {
    const item = sources.getBucket(session.source).items.find(
      (it) => it.id.toLowerCase() === session.conversationId,
    );
    return item?.title || session.conversationId;
  }
  return session.cwd || session.source;
}

function openConversationRoute(source: Harness, conversationId?: string) {
  if (!conversationId) return;
  emit("close");
  void router.push(
    `/read/${encodeURIComponent(source)}/${encodeURIComponent(conversationId)}`,
  );
}

const pendingItems = computed(() =>
  allItems.value.filter((m) => isPendingMail(m)),
);
const activeCount = computed(
  () => standbySessions.value.length + pendingItems.value.length,
);
const historyItems = computed(() =>
  allItems.value.filter((m) => m.status === "delivered" || m.status === "cancelled"),
);

interface PendingConversationGroup {
  key: string;
  targetSource: Harness;
  targetConversationId?: string;
  sourceName: string;
  targetLabel: string;
  progressSummary: string;
  reviewItems: ContextMail[];
  runningItems: ContextMail[];
  queuedItems: ContextMail[];
  canMergeRun: boolean;
  blockedByReview: boolean;
}

const pendingGroups = computed<PendingConversationGroup[]>(() => {
  const bucket = new Map<
    string,
    {
      targetSource: Harness;
      targetConversationId?: string;
      sample: ContextMail;
      progress?: MailTargetProgress;
      reviewItems: ContextMail[];
      runningItems: ContextMail[];
      queuedItems: ContextMail[];
    }
  >();

  for (const item of pendingItems.value) {
    const key = item.targetConversationId
      ? `${item.targetSource}:id:${item.targetConversationId.toLowerCase()}`
      : item.targetCwd
        ? `${item.targetSource}:cwd:${item.targetCwd.toLowerCase()}`
        : `${item.targetSource}:single:${item.id}`;
    let group = bucket.get(key);
    if (!group) {
      group = {
        targetSource: item.targetSource,
        targetConversationId: item.targetConversationId,
        sample: item,
        progress: item.targetProgress,
        reviewItems: [],
        runningItems: [],
        queuedItems: [],
      };
      bucket.set(key, group);
    }
    if (!group.progress && item.targetProgress) {
      group.progress = item.targetProgress;
    }
    if (isMailNeedsReview(item)) {
      group.reviewItems.push(item);
    } else if (isItemRunning(item)) {
      group.runningItems.push(item);
    } else {
      group.queuedItems.push(item);
    }
  }

  const list: PendingConversationGroup[] = [];
  for (const [key, g] of bucket.entries()) {
    g.reviewItems.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    g.runningItems.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    g.queuedItems.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    const blockedByReview = g.reviewItems.length > 0;
    const canMergeRun =
      g.queuedItems.length >= 2 &&
      !blockedByReview &&
      g.runningItems.length === 0 &&
      Boolean(g.targetConversationId) &&
      g.queuedItems.every((item) => item.status === "queued" && canRunNow(item));

    const sourceName = sources.getPluginLabel(g.targetSource);
    const rawTargetLabel = resolveMailTargetTitle(g.sample, (sourceId) => sources.getBucket(sourceId).items);
    const targetLabel =
      rawTargetLabel.toLowerCase().startsWith(`${sourceName.toLowerCase()} `)
        ? rawTargetLabel.slice(sourceName.length).trim() || rawTargetLabel
        : rawTargetLabel;

    list.push({
      key,
      targetSource: g.targetSource,
      targetConversationId: g.targetConversationId,
      sourceName,
      targetLabel,
      progressSummary: formatTargetProgressSummary(g.progress, {
        forceRunning: g.runningItems.length > 0,
      }),
      reviewItems: g.reviewItems,
      runningItems: g.runningItems,
      queuedItems: g.queuedItems,
      canMergeRun,
      blockedByReview,
    });
  }

  // 有需确认任务的对话置顶显示，其次运行中，再按最近入队排序
  list.sort((a, b) => {
    const score = (g: PendingConversationGroup) =>
      g.reviewItems.length > 0 ? 3 : g.runningItems.length > 0 ? 2 : 1;
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    const lastA = [...a.reviewItems, ...a.runningItems, ...a.queuedItems].at(-1)?.createdAt ?? "";
    const lastB = [...b.reviewItems, ...b.runningItems, ...b.queuedItems].at(-1)?.createdAt ?? "";
    return lastB.localeCompare(lastA);
  });
  return list;
});

function sourceLabel(item: ContextMail): string {
  return formatMailOriginLabel(item, sources.state.plugins);
}

function preloadQueueSourceTitles() {
  if (!props.open) return;
  const needed = new Set<string>();
  for (const s of standbySessions.value) {
    if (s.conversationId) needed.add(s.source);
  }
  for (const item of allItems.value) {
    if (item.targetConversationId) needed.add(item.targetSource);
  }
  for (const sourceId of needed) {
    if (!sources.enabledPlugins.value.some((p) => p.id === sourceId)) continue;
    const bucket = sources.getBucket(sourceId);
    if (bucket.items.length === 0 && !bucket.loadingList) {
      void sources.loadList(sourceId);
    }
  }
}

watch(
  [() => props.open, allItems, standbySessions],
  ([isOpen]) => {
    if (isOpen) preloadQueueSourceTitles();
  },
  { immediate: true },
);

function isItemRunning(item: ContextMail): boolean {
  return item.status === "running" || runningIds.value.has(item.id);
}

function itemHintText(item: ContextMail): string {
  if (isItemRunning(item)) {
    const creating =
      item.executionPhase === "creating_session" ||
      (item.isNewConversation && !item.targetConversationId);
    return creating
      ? "正在初始化新对话"
      : "正在后台执行，结果将自动同步";
  }
  if (isMailNeedsReview(item)) {
    if (item.isNewConversation) {
      return item.interruptedReason || item.lastError || "新建对话中断，请确认后再处理";
    }
    if (item.timeoutKind === "hard_cap") {
      return (
        item.interruptedReason ||
        "连续运行已达设定时长上限，已自动暂停。请先打开原对话确认是否已完成，避免重复执行。"
      );
    }
    if (item.timeoutKind === "idle") {
      return (
        item.interruptedReason ||
        "长时间没有新进展，已自动暂停。请先打开原对话确认结果，避免重复执行。"
      );
    }
    return (
      item.interruptedReason ||
      item.lastError ||
      "上次运行被中断，请先打开原对话确认结果再决定是否重新发送。"
    );
  }
  if (item.status === "paused_hop_limit") {
    return item.waitReasonText || `已达连续联动上限（${item.hopCount}/${item.maxHops} 轮），确认后可重置继续`;
  }
  if (item.status === "queued" && item.lastError) {
    return `上次发送失败：${item.lastError}`;
  }
  return "";
}

async function copyItem(item: ContextMail) {
  clearFeedback();
  try {
    await writeClipboard(item.content);
    noticeMsg.value = "已复制消息内容。";
  } catch {
    errorMsg.value = "无法访问剪贴板，请打开详情手动复制。";
  }
}

async function copyPullPrompt(item: ContextMail) {
  clearFeedback();
  try {
    await writeClipboard(buildPullPromptText(item));
    noticeMsg.value = "已复制拉取口令，粘贴到原窗口即可带入。";
  } catch {
    errorMsg.value = "无法访问剪贴板，请打开详情手动复制。";
  }
}

function canRunNow(item: ContextMail): boolean {
  if (item.isNewConversation && !item.targetConversationId) {
    return false;
  }
  if (
    item.status !== "queued" &&
    item.status !== "paused_hop_limit" &&
    !isMailNeedsReview(item)
  ) {
    return false;
  }
  if (!item.targetConversationId) return false;
  if (
    item.status === "queued" &&
    !isMailNeedsReview(item) &&
    (item.waitReasonCode === "target_running" ||
      item.waitReasonCode === "target_busy" ||
      item.waitReasonCode === "blocked_by_review")
  ) {
    return false;
  }
  return (
    sources.canPluginWakeChannel(item.targetSource, item.targetClientChannel) &&
    Boolean(cliStatus.value?.[item.targetSource])
  );
}

function openPreview(item: ContextMail, refs = item.references ?? [], text = item.content) {
  previewState.value = {
    open: true,
    title: refs.length && !text ? "参考对话内容预览" : "消息详情",
    subtitle: `${sourceLabel(item)} → ${resolveMailTargetTitle(item, (sourceId) => sources.getBucket(sourceId).items)}`,
    instructionText: text,
    references: refs,
  };
}

function refillCreateFromItem(item: ContextMail) {
  openCreateWithDraft({
    sourceId: item.targetSource,
    cwd: item.targetCwd || "",
    prompt: item.content,
    references: item.references ?? [],
    model: item.targetModel,
    effort: item.targetEffort,
    serviceTier: item.targetServiceTier,
  });
}

async function runItem(item: ContextMail, retryReview = false) {
  busy.value = true;
  runningIds.value = new Set([...runningIds.value, item.id]);
  clearFeedback();
  try {
    await updateMailbox("resume", {
      id: item.id,
      confirmed: true,
      ...(retryReview ? { retryReview: true } : {}),
    });
    noticeMsg.value = "已转入后台运行，进度会自动同步。";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/已在后台运行中|已发送完成/.test(msg)) {
      noticeMsg.value = msg;
    } else {
      errorMsg.value = msg;
    }
  } finally {
    const next = new Set(runningIds.value);
    next.delete(item.id);
    runningIds.value = next;
    busy.value = false;
    await sources.loadMailbox();
  }
}

async function mergeAndRunGroup(group: PendingConversationGroup) {
  if (group.queuedItems.length < 2) return;
  const ids = group.queuedItems.map((m) => m.id);
  busy.value = true;
  runningIds.value = new Set([...runningIds.value, ...ids]);
  clearFeedback();
  try {
    await mergeAndRunMailbox(ids);
    noticeMsg.value = `已将 ${ids.length} 条消息按顺序打包发往 ${group.sourceName}，正在后台运行。`;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    const next = new Set(runningIds.value);
    for (const id of ids) next.delete(id);
    runningIds.value = next;
    busy.value = false;
    await sources.loadMailbox();
  }
}

async function resolveItemReview(
  item: ContextMail,
  action: "done" | "cancel",
  waitingCount = 0,
) {
  busy.value = true;
  clearFeedback();
  try {
    await resolveMailboxReview({ id: item.id, action });
    if (action === "done") {
      noticeMsg.value =
        waitingCount >= 2
          ? `已确认完成，下方 ${waitingCount} 条待发消息已解锁，可点击「一起发送」继续。`
          : waitingCount === 1
            ? "已确认完成，下方待发消息已解锁。"
            : "已确认完成并归入历史记录。";
    } else {
      noticeMsg.value = "已放弃该任务。";
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
    await sources.loadMailbox();
  }
}

function requestStopRunning(item: ContextMail) {
  stopConfirmError.value = "";
  stopConfirmItem.value = item;
}

async function confirmStopRunning() {
  const target = stopConfirmItem.value;
  if (!target) return;
  busy.value = true;
  stopConfirmError.value = "";
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    await updateMailbox("cancel", { id: target.id });
    stopConfirmItem.value = null;
    noticeMsg.value = "已停止该后台运行任务，已落盘内容完整保留。";
  } catch (err) {
    stopConfirmError.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
    await sources.loadMailbox();
  }
}

async function cancelItem(item: ContextMail) {
  busy.value = true;
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    await updateMailbox("cancel", { id: item.id });
    noticeMsg.value = "已撤销该待发送消息。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
    await sources.loadMailbox();
  }
}

async function probePeerStatus(item: ContextMail) {
  if (probingIds.value.has(item.id)) return;
  probingIds.value = new Set([...probingIds.value, item.id]);
  try {
    const res = await probeMailboxPeer(item.id);
    probeSummaries.value = { ...probeSummaries.value, [item.id]: res.summaryText };
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    const next = new Set(probingIds.value);
    next.delete(item.id);
    probingIds.value = next;
  }
}

async function resetAndRunItem(item: ContextMail) {
  busy.value = true;
  clearFeedback();
  const triggerNow = canRunNow(item);
  if (triggerNow) runningIds.value = new Set([...runningIds.value, item.id]);
  try {
    const res = await resetMailboxTaskHops(item.id, triggerNow);
    noticeMsg.value = res.handedToStandby
      ? "已重置联动轮次并转交待命对话继续处理。"
      : res.triggered
        ? "已重置联动轮次并在后台立即继续运行。"
        : "已重置联动轮次，将在原窗口下一次提问时带入。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (triggerNow) {
      const next = new Set(runningIds.value);
      next.delete(item.id);
      runningIds.value = next;
    }
    busy.value = false;
    await sources.loadMailbox();
  }
}

async function confirmClearHistory() {
  busy.value = true;
  clearFeedback();
  try {
    const res = await sources.clearHistory();
    clearHistoryConfirmOpen.value = false;
    noticeMsg.value = `已清空 ${res.removedCount} 条历史记录。`;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiDialog :open="open" title="全局协作与任务队列" @close="emit('close')">
    <div style="display: grid; gap: 16px">
      <div
        style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap"
      >
        <UiSegmented
          v-model="tab"
          :options="[
            { value: 'pending', label: `进行中 (${activeCount})` },
            { value: 'history', label: `历史记录 (${historyItems.length})` },
          ]"
          size="sm"
          label="队列视图切换"
          tabular
        />
        <UiButton
          v-if="tab === 'history' && historyItems.length > 0"
          variant="ghost"
          tone="danger"
          :disabled="busy"
          @click="clearHistoryConfirmOpen = true"
        >
          清空历史记录
        </UiButton>
      </div>

      <UiAlert
        v-if="errorMsg || noticeMsg"
        role="status"
        :tone="errorMsg ? 'error' : 'info'"
        closable
        close-label="关闭提示"
        @close="clearFeedback"
      >
        {{ errorMsg || noticeMsg }}
      </UiAlert>

      <Transition name="md3e-tab-panel" mode="out-in">
        <div
          v-if="tab === 'pending'"
          key="pending"
          :style="activeCount > 0 ? 'display: grid; gap: 14px; align-content: start; min-height: 244px' : 'display: grid; gap: 12px'"
        >
          <UiCard
            v-if="activeCount === 0"
            elevation="low"
            shape="md"
            class="dialog-empty-box is-roomy"
          >
            当前没有进行中的待命监听或跨助手任务
          </UiCard>

          <!-- 待命会话 -->
          <section v-if="standbySessions.length > 0" style="display: grid; gap: 8px">
            <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap">
              <strong class="md3e-tabular" style="font-size: 13px; color: var(--m3-on-surface)">
                待命中的对话 ({{ standbySessions.length }})
              </strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
                仅结束原地待命，不影响已发出的后台任务
              </span>
            </div>
            <UiCard
              v-for="session in standbySessions"
              :key="standbyKey(session)"
              elevation="low"
              shape="md"
              class="queue-standby-row"
            >
              <div style="display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; flex-wrap: wrap">
                <UiAvatar kind="plugin" :plugin-id="session.source" :size="15" />
                <strong style="max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  {{ standbyTargetTitle(session) }}
                </strong>
                <span class="reader-meta-divider" />
                <span style="color: var(--m3-primary); font-weight: 600">待命接收中</span>
              </div>
              <div style="display: inline-flex; align-items: center; gap: 8px">
                <UiButton
                  v-if="session.conversationId"
                  variant="ghost"
                  @click="openConversationRoute(session.source, session.conversationId)"
                >
                  <UiIcon name="chat" :size="14" />
                  <span>打开原对话</span>
                </UiButton>
                <template v-if="confirmingStandbyKey === standbyKey(session)">
                  <UiButton
                    variant="ghost"
                    tone="danger"
                    style="font-weight: 600"
                    :disabled="busy"
                    @click="stopActiveStandby(session)"
                  >
                    确认结束
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    :disabled="busy"
                    @click="confirmingStandbyKey = ''"
                  >
                    取消
                  </UiButton>
                </template>
                <UiButton
                  v-else
                  variant="ghost"
                  tone="danger"
                  :disabled="busy"
                  @click="stopActiveStandby(session)"
                >
                  结束待命
                </UiButton>
              </div>
            </UiCard>
          </section>

          <!-- 按目标对话归组的进行中任务 -->
          <section v-if="pendingGroups.length > 0" style="display: grid; gap: 12px">
            <UiCard
              v-for="group in pendingGroups"
              :key="group.key"
              elevation="low"
              shape="lg"
              :class="['queue-group-card', { 'has-review': group.reviewItems.length > 0 }]"
            >
              <!-- 对话组头：来源与工作区 + 实时活跃摘要 + 打开原对话直达 -->
              <div class="queue-group-head">
                <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap">
                  <UiAvatar kind="plugin" :plugin-id="group.targetSource" :size="16" style="flex-shrink: 0" />
                  <strong style="font-size: 13px; color: var(--m3-on-surface)">
                    {{ group.sourceName }} / {{ group.targetLabel }}
                  </strong>
                  <span
                    v-if="group.progressSummary"
                    style="font-size: 12px; color: var(--m3-on-surface-variant)"
                  >
                    {{ group.progressSummary }}
                  </span>
                </div>
                <UiButton
                  v-if="group.targetConversationId"
                  variant="ghost"
                  tone="primary"
                  @click="openConversationRoute(group.targetSource, group.targetConversationId)"
                >
                  <UiIcon name="chat" :size="14" />
                  <span>打开原对话</span>
                </UiButton>
              </div>

              <!-- 1. 需确认项（置顶） -->
              <template v-for="(item, idx) in group.reviewItems" :key="item.id">
                <div :class="{ 'queue-group-item-sep': idx > 0 }">
                  <PendingMailCard
                    :item="item"
                    scope="global"
                    grouped
                    :running="isItemRunning(item)"
                    :can-run-now="canRunNow(item)"
                    :busy="busy"
                    :hint-text="itemHintText(item)"
                    :blocked-queued-count="group.queuedItems.length"
                    :probe-summary="probeSummaries[item.id]"
                    :probing="probingIds.has(item.id)"
                    @preview="openPreview(item)"
                    @preview-ref="(refItem) => openPreview(item, [refItem], '')"
                    @retry-review="runItem(item, true)"
                    @resolve-review="(action) => resolveItemReview(item, action, group.queuedItems.length)"
                    @refill-create="refillCreateFromItem(item)"
                    @probe-peer="probePeerStatus(item)"
                    @copy="copyItem(item)"
                    @jump="openConversationRoute(item.targetSource, item.targetConversationId)"
                  />
                </div>
              </template>

              <!-- 2. 运行中项 -->
              <template v-for="(item, idx) in group.runningItems" :key="item.id">
                <div :class="{ 'queue-group-item-sep': idx > 0 || group.reviewItems.length > 0 }">
                  <PendingMailCard
                    :item="item"
                    scope="global"
                    grouped
                    :running="true"
                    :can-run-now="false"
                    :busy="busy"
                    :hint-text="itemHintText(item)"
                    :probe-summary="probeSummaries[item.id]"
                    :probing="probingIds.has(item.id)"
                    @preview="openPreview(item)"
                    @preview-ref="(refItem) => openPreview(item, [refItem], '')"
                    @abort-running="requestStopRunning(item)"
                    @probe-peer="probePeerStatus(item)"
                    @copy="copyItem(item)"
                    @jump="openConversationRoute(item.targetSource, item.targetConversationId)"
                  />
                </div>
              </template>

              <!-- 3. 同对话多条待发消息提示条与合并发送入口 -->
              <div
                v-if="group.queuedItems.length >= 2"
                class="queue-group-merge-bar"
              >
                <span
                  :style="{
                    color: group.blockedByReview
                      ? 'var(--m3-error)'
                      : 'var(--m3-on-surface-variant)',
                    fontWeight: group.blockedByReview ? 500 : 400,
                  }"
                >
                  <template v-if="group.blockedByReview">
                    还有 {{ group.queuedItems.length }} 条消息等待发送，先处理上方暂停的任务即可继续
                  </template>
                  <template v-else>
                    同对话有 {{ group.queuedItems.length }} 条待发消息，建议打包一次发出以免漏掉补充说明
                  </template>
                </span>
                <UiButton
                  v-if="group.canMergeRun || group.blockedByReview"
                  :variant="group.canMergeRun ? 'filled' : 'outlined'"
                  size="sm"
                  :disabled="busy || !group.canMergeRun"
                  @click="mergeAndRunGroup(group)"
                >
                  一起发送 ({{ group.queuedItems.length }} 条)
                </UiButton>
              </div>

              <!-- 4. 待发消息列表 -->
              <template v-for="(item, idx) in group.queuedItems" :key="item.id">
                <div
                  :class="{
                    'queue-group-item-sep':
                      idx > 0 ||
                      group.reviewItems.length > 0 ||
                      group.runningItems.length > 0 ||
                      group.queuedItems.length >= 2,
                  }"
                >
                  <PendingMailCard
                    :item="item"
                    scope="global"
                    grouped
                    :queue-order="group.queuedItems.length >= 2 ? idx + 1 : undefined"
                    :hide-single-run="group.queuedItems.length >= 2"
                    :running="isItemRunning(item)"
                    :can-run-now="canRunNow(item)"
                    :busy="busy"
                    :hint-text="itemHintText(item)"
                    :probe-summary="probeSummaries[item.id]"
                    :probing="probingIds.has(item.id)"
                    @preview="openPreview(item)"
                    @preview-ref="(refItem) => openPreview(item, [refItem], '')"
                    @run="runItem(item)"
                    @reset-hops="resetAndRunItem(item)"
                    @probe-peer="probePeerStatus(item)"
                    @cancel="cancelItem(item)"
                    @copy="copyItem(item)"
                    @copy-pull="copyPullPrompt(item)"
                    @jump="openConversationRoute(item.targetSource, item.targetConversationId)"
                  />
                </div>
              </template>
            </UiCard>
          </section>
        </div>

        <div
          v-else
          key="history"
          :style="historyItems.length > 0 ? 'display: grid; gap: 12px; align-content: start; min-height: 244px' : 'display: grid; gap: 12px'"
        >
          <UiCard
            v-if="historyItems.length === 0"
            elevation="low"
            shape="md"
            class="dialog-empty-box is-roomy"
          >
            暂无历史发送记录
          </UiCard>
          <PendingMailCard
            v-for="item in historyItems"
            :key="item.id"
            :item="item"
            scope="global"
            :running="isItemRunning(item)"
            :can-run-now="false"
            :busy="busy"
            :hint-text="itemHintText(item)"
            @preview="openPreview(item)"
            @preview-ref="(refItem) => openPreview(item, [refItem], '')"
            @copy="copyItem(item)"
            @jump="openConversationRoute(item.targetSource, item.targetConversationId)"
          />
        </div>
      </Transition>
    </div>

    <MessagePreviewDialog
      :open="previewState.open"
      :title="previewState.title"
      :subtitle="previewState.subtitle"
      :instruction-text="previewState.instructionText"
      :references="previewState.references"
      @close="previewState.open = false"
    />

    <StopTaskConfirmDialog
      :open="Boolean(stopConfirmItem)"
      :target-label="stopConfirmItem ? resolveMailTargetTitle(stopConfirmItem, (sid) => sources.getBucket(sid).items) : ''"
      :step-count="stopConfirmItem?.targetProgress?.toolCallCount ?? 0"
      :busy="busy"
      :error-text="stopConfirmError"
      @cancel="() => { if (!busy) { stopConfirmItem = null; stopConfirmError = ''; } }"
      @confirm="confirmStopRunning"
    />

    <UiDialog
      variant="confirm"
      :open="clearHistoryConfirmOpen"
      title="清空历史记录"
      @close="() => { if (!busy) clearHistoryConfirmOpen = false; }"
    >
      <p class="active-task-confirm-desc md3e-tabular">
        确定清空全部 {{ historyItems.length }} 条已完成与已取消的历史记录吗？进行中和等待发送的任务不会受影响。
      </p>
      <template #actions>
        <UiButton variant="outlined" size="md" :disabled="busy" @click="clearHistoryConfirmOpen = false">取消</UiButton>
        <UiButton variant="filled" tone="danger" size="md" :disabled="busy" @click="confirmClearHistory">确认清空</UiButton>
      </template>
    </UiDialog>
  </UiDialog>
</template>
