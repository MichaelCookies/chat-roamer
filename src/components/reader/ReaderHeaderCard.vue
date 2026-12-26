<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import type { SharedExportContentOptions } from "../../../shared/conversation-export";
import { isScratchConversation } from "../../../shared/scratch-workspace";
import {
  resolvePluginWorkbench,
  type ConversationDetail,
  type SourcePluginSummary,
} from "../../../shared/types";
import { useAppToasts } from "../../composables/useAppToasts";
import { useReaderExport } from "../../composables/useReaderExport";
import { useWorkbenchLayout } from "../../composables/useWorkbenchLayout";
import { launchExternalUri, resolveExternalOpenAction } from "../../lib/external-open";
import { formatDateTime } from "../../lib/format";
import { writeClipboard } from "../../lib/markdown";
import { useSourcesStore } from "../../stores/sources";
import {
  UiAlert,
  UiBadge,
  UiButton,
  UiCard,
  UiChip,
  UiDisclosure,
  UiFlyout,
  UiIcon,
  UiIconButton,
  UiMenuItem,
  UiProgress,
  UiSpinner,
  type ProgressSegment,
} from "../ui";
import ReaderExportMenu from "./ReaderExportMenu.vue";

export type { SharedExportContentOptions };

const props = defineProps<{
  detail: ConversationDetail;
  sourceId: string;
  activePlugin?: SourcePluginSummary;
  isLocalAssistant: boolean;
  canCreateAny?: boolean;
  isConversationRunning: boolean;
  isCurrentStandby: boolean;
  hasQueuedStandby: boolean;
  statusLabel: string;
  composerBusy: boolean;
  pdfExporting?: boolean;
}>();

const emit = defineEmits<{
  openCreateFromRef: [];
  openRename: [];
  openRenameWorkspace: [];
  openSettings: [];
  openAutoCollab: [];
  stopStandby: [];
  print: [options: SharedExportContentOptions];
}>();

const sources = useSourcesStore();
const { pushToast } = useAppToasts();
const workbench = useWorkbenchLayout();
const readerExport = useReaderExport();

const headerStyle = computed(
  () => resolvePluginWorkbench(props.activePlugin?.workbench).readerHeaderStyle,
);
const isPinnedAsSplit = computed(
  () =>
    workbench.pinnedReference.value?.sourceId === props.sourceId &&
    workbench.pinnedReference.value?.conversationId === props.detail.id,
);
function togglePinSplit() {
  if (isPinnedAsSplit.value) {
    workbench.clearPinnedReference();
  } else {
    workbench.pinReference({
      sourceId: props.sourceId,
      conversationId: props.detail.id,
      title: props.detail.title,
    });
  }
}

const isScratchCwd = computed(() => isScratchConversation(props.detail));
const canRenameConversation = computed(
  () => Boolean(props.activePlugin?.capabilities.supportsConversationRename) && !sources.isLocalOverlay(props.sourceId, props.detail.id),
);
const workspaceAlias = computed(() =>
  props.detail.cwd && !isScratchCwd.value ? sources.getWorkspaceAlias(props.sourceId, props.detail.cwd) : "",
);
const externalOpenAction = computed(() =>
  props.isLocalAssistant ? resolveExternalOpenAction(props.activePlugin, props.detail) : null,
);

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

const titleHeadingRef = ref<HTMLElement | null>(null);
const titleExpanded = ref(false);
const titleOverflows = ref(false);
const folderRowRef = ref<HTMLElement | null>(null);
const folderTextRef = ref<HTMLElement | null>(null);
const folderExpanded = ref(false);
const folderOverflows = ref(false);
const sysInstOpen = ref(false);
const cwdCopied = ref(false);
const moreMenuOpen = ref(false);
let titleResizeObserver: ResizeObserver | null = null;
let folderResizeObserver: ResizeObserver | null = null;

const folderDisplayText = computed(() => workspaceAlias.value || props.detail.cwd || "");

const lastUpdatedText = computed(() => {
  const iso = props.detail.endedAt || props.detail.updatedAt || props.detail.lastActivityAt;
  const formatted = formatDateTime(iso);
  return formatted ? `最后更新于 ${formatted}` : "";
});

const tokenDistribution = computed(() => {
  const s = props.detail.stats;
  const total = Math.max(1, s.totalTokens);
  const segs: ProgressSegment[] = [];
  if (s.userTokens > 0) segs.push({ key: "user", percent: (s.userTokens / total) * 100, className: "token-split-seg--user" });
  if (s.modelTokens > 0) segs.push({ key: "model", percent: (s.modelTokens / total) * 100, className: "token-split-seg--model" });
  if (s.thoughtTokens > 0) segs.push({ key: "thought", percent: (s.thoughtTokens / total) * 100, className: "token-split-seg--thought" });
  return {
    segments: segs,
    thoughtShare: Math.round((s.thoughtTokens / total) * 100),
  };
});

const showToolStats = computed(
  () => (props.detail.stats.toolCallCount ?? 0) > 0 || Boolean(props.activePlugin?.capabilities.supportsToolCalls),
);
const showGroundingStats = computed(
  () => (props.detail.stats.groundingCount ?? 0) > 0 || Boolean(props.activePlugin?.capabilities.supportsGrounding),
);

function measureTitleOverflow() {
  const el = titleHeadingRef.value;
  if (!el) { titleOverflows.value = false; return; }
  if (!titleExpanded.value) titleOverflows.value = el.scrollWidth > el.clientWidth + 1;
}

function attachTitleObserver() {
  titleResizeObserver?.disconnect();
  titleResizeObserver = null;
  if (typeof ResizeObserver === "undefined" || !titleHeadingRef.value) return;
  titleResizeObserver = new ResizeObserver(measureTitleOverflow);
  titleResizeObserver.observe(titleHeadingRef.value);
  measureTitleOverflow();
}

function toggleTitleExpanded() {
  titleExpanded.value = !titleExpanded.value;
  if (!titleExpanded.value) void nextTick(measureTitleOverflow);
}

function measureFolderOverflow() {
  const el = folderTextRef.value;
  if (!el) { folderOverflows.value = false; return; }
  if (!folderExpanded.value) folderOverflows.value = el.scrollWidth > el.clientWidth + 1;
}

function attachFolderObserver() {
  folderResizeObserver?.disconnect();
  folderResizeObserver = null;
  if (typeof ResizeObserver === "undefined" || !folderTextRef.value) return;
  folderResizeObserver = new ResizeObserver(measureFolderOverflow);
  folderResizeObserver.observe(folderTextRef.value);
  if (folderRowRef.value) folderResizeObserver.observe(folderRowRef.value);
  measureFolderOverflow();
}

function toggleFolderExpanded() {
  folderExpanded.value = !folderExpanded.value;
  if (!folderExpanded.value) void nextTick(measureFolderOverflow);
}

function copyCwd() {
  if (!props.detail.cwd) return;
  void writeClipboard(props.detail.cwd).then(() => {
    cwdCopied.value = true;
    setTimeout(() => { cwdCopied.value = false; }, 1800);
  }).catch(() => undefined);
}

watch(() => props.detail.id, () => {
  moreMenuOpen.value = false;
  sysInstOpen.value = false;
  titleExpanded.value = false;
  titleOverflows.value = false;
  folderExpanded.value = false;
  folderOverflows.value = false;
});

watch(folderDisplayText, () => {
  folderExpanded.value = false;
  void nextTick(attachFolderObserver);
});

watch([titleHeadingRef, () => props.detail.title], () => { void nextTick(attachTitleObserver); }, { immediate: true });
watch([folderRowRef, folderTextRef, folderDisplayText], () => { void nextTick(attachFolderObserver); }, { immediate: true });

onBeforeUnmount(() => {
  titleResizeObserver?.disconnect();
  titleResizeObserver = null;
  folderResizeObserver?.disconnect();
  folderResizeObserver = null;
});
</script>

<template>
  <UiCard as="section" shape="xl" class="reader-header-card">
    <div class="reader-header-top">
      <div class="reader-title-group">
        <h1
          ref="titleHeadingRef"
          class="reader-title"
          :class="{ 'is-collapsed': !titleExpanded }"
          :style="titleExpanded ? 'flex: 1 1 0' : ''"
          :title="titleOverflows && !titleExpanded ? detail.title : undefined"
        >
          {{ detail.title }}
        </h1>
        <UiIconButton
          v-if="titleOverflows || titleExpanded"
          class="reader-title-toggle"
          :class="{ 'is-open': titleExpanded }"
          :aria-expanded="titleExpanded"
          :aria-label="titleExpanded ? '收起完整标题' : '展开完整标题'"
          :title="titleExpanded ? '收起完整标题' : '展开完整标题'"
          @click="toggleTitleExpanded"
        >
          <UiIcon name="chevron-down" :size="20" class="md3e-disclosure-chevron" :style="titleExpanded ? 'transform: rotate(180deg)' : ''" />
        </UiIconButton>
      </div>

      <div class="reader-header-actions">
        <UiButton
          v-if="externalOpenAction"
          variant="tonal"
          size="sm"
          class="reader-external-open-btn"
          @click="openExternalClient"
        >
          <UiIcon name="external-link" :size="15" />
          <span>{{ externalOpenAction.label }}</span>
        </UiButton>

        <ReaderExportMenu
          v-if="!readerExport.headerScrolledOut.value"
          align="end"
        />

        <UiFlyout
          :open="moreMenuOpen"
          direction="down"
          align="end"
          :surface-style="{ right: '0', top: 'calc(100% + 6px)', minWidth: '176px' }"
          @close="moreMenuOpen = false"
        >
          <template #anchor>
            <UiButton variant="ghost" :aria-expanded="moreMenuOpen" aria-haspopup="menu" @click="moreMenuOpen = !moreMenuOpen">
              <span>更多选项</span>
              <UiIcon name="chevron-down" :size="15" />
            </UiButton>
          </template>
          <UiMenuItem class="reader-pin-split-item" @click="moreMenuOpen = false; togglePinSplit()">
            <UiIcon name="swap" :size="15" />
            <span>{{ isPinnedAsSplit ? "取消右侧对照分屏" : "固定到右侧对照副窗" }}</span>
          </UiMenuItem>
          <UiMenuItem v-if="canRenameConversation" @click="moreMenuOpen = false; emit('openRename')">
            <UiIcon name="edit" :size="15" />
            <span>重命名对话</span>
          </UiMenuItem>
          <UiMenuItem @click="moreMenuOpen = false; void sources.toggleStar(sourceId, detail.id)">
            <UiIcon :name="detail.meta.starred ? 'star' : 'star-outline'" :size="15" />
            <span>{{ detail.meta.starred ? "取消收藏" : "收藏" }}</span>
          </UiMenuItem>
          <UiMenuItem @click="moreMenuOpen = false; emit('openSettings')">
            <UiIcon name="tune" :size="15" />
            <span>参数与批注</span>
          </UiMenuItem>
        </UiFlyout>
      </div>
    </div>

    <div class="reader-meta-line">
      <UiBadge
        v-if="headerStyle === 'trajectory-strip'"
        :tone="detail.clientChannel === 'cli' ? 'secondary' : 'primary'"
        shape="soft"
      >
        <UiIcon :name="detail.clientChannel === 'cli' ? 'terminal' : 'sparkles'" :size="13" />
        <span>{{ detail.clientChannel === "cli" ? (detail.clientChannelLabel || "CLI 终端轨迹") : "IDE 桌面轨迹" }}</span>
      </UiBadge>
      <template v-if="isLocalAssistant">
        <span class="reader-status-inline" :class="{ 'is-running': isConversationRunning || isCurrentStandby }">
          <UiSpinner v-if="isConversationRunning" inline />
          <UiIcon v-else-if="isCurrentStandby" name="sparkles" :size="16" />
          <UiIcon v-else name="check-circle" :size="16" />
          <span>{{ statusLabel }}</span>
        </span>
        <template v-if="!isConversationRunning && (isCurrentStandby || hasQueuedStandby)">
          <UiButton variant="ghost" @click="emit('openAutoCollab')">{{ isCurrentStandby ? "查看状态" : "查看口令" }}</UiButton>
          <UiButton variant="ghost" tone="danger" :disabled="composerBusy" @click="emit('stopStandby')">
            {{ isCurrentStandby ? "结束待命" : "取消" }}
          </UiButton>
        </template>
        <span v-if="lastUpdatedText" class="reader-meta-divider" />
      </template>
      <span v-if="lastUpdatedText" class="md3e-tabular">{{ lastUpdatedText }}</span>
      <template v-if="headerStyle !== 'document-brief'">
        <span class="reader-meta-divider" />
        <span class="md3e-tabular">{{ detail.stats.turnCount }} 轮问答</span>
        <template v-if="showToolStats && (detail.stats.toolCallCount ?? 0) > 0">
          <span class="reader-meta-divider" />
          <span class="md3e-tabular">{{ detail.stats.toolCallCount }} 步工具</span>
        </template>
        <template v-if="detail.stats.totalTokens > 0">
          <span class="reader-meta-divider" />
          <span class="md3e-tabular">{{ detail.stats.totalTokens.toLocaleString() }} Token</span>
        </template>
        <template v-if="detail.stats.thoughtCount > 0">
          <span class="reader-meta-divider" />
          <span class="md3e-tabular">思考 {{ detail.stats.thoughtCount }}/{{ detail.stats.modelMessageCount }}</span>
        </template>
      </template>
    </div>

    <UiAlert
      v-if="readerExport.exportError.value"
      tone="error"
      role="status"
      closable
      close-label="关闭导出错误提示"
      @close="readerExport.exportError.value = ''"
    >
      {{ readerExport.exportError.value }}
    </UiAlert>

    <div v-if="isScratchCwd" class="reader-folder-row">
      <span class="reader-folder-label">
        <UiIcon name="chat" :size="15" />
        <span>临时对话（无绑定工程目录）</span>
      </span>
    </div>
    <div v-else-if="detail.cwd" ref="folderRowRef" class="reader-folder-row">
      <span class="reader-folder-label">
        <UiIcon name="folder" :size="15" />
        <span>项目文件夹</span>
      </span>
      <UiChip
        variant="folder"
        :interactive="false"
        :class="{ 'is-expanded': folderExpanded }"
        :title="workspaceAlias ? detail.cwd : (folderOverflows && !folderExpanded ? detail.cwd : undefined)"
      >
        <span
          ref="folderTextRef"
          class="reader-folder-text"
          :class="{ 'is-collapsed': !folderExpanded }"
        >{{ folderDisplayText }}</span>
        <UiIconButton
          v-if="folderOverflows || folderExpanded"
          size="xs"
          class="reader-folder-expand-btn"
          :aria-expanded="folderExpanded"
          :aria-label="folderExpanded ? '收起完整路径' : '展开完整路径'"
          :title="folderExpanded ? '收起完整路径' : '展开完整路径'"
          @click="toggleFolderExpanded"
        >
          <UiIcon
            name="chevron-down"
            :size="15"
            class="md3e-disclosure-chevron"
            :style="folderExpanded ? 'transform: rotate(180deg)' : ''"
          />
        </UiIconButton>
      </UiChip>
      <div class="reader-folder-actions">
        <UiIconButton
          size="sm"
          class="reader-folder-action-btn"
          :aria-label="cwdCopied ? '已复制项目文件夹路径' : '复制项目文件夹路径'"
          :title="cwdCopied ? '已复制项目文件夹路径' : '复制项目文件夹路径'"
          @click="copyCwd"
        >
          <UiIcon :name="cwdCopied ? 'check' : 'copy'" :size="14" />
        </UiIconButton>
        <UiIconButton
          size="sm"
          class="reader-folder-action-btn"
          :aria-label="workspaceAlias ? '修改项目显示名称' : '设置项目显示名称'"
          :title="workspaceAlias ? '修改项目显示名称' : '设置项目显示名称'"
          @click="emit('openRenameWorkspace')"
        >
          <UiIcon name="edit" :size="14" />
        </UiIconButton>
      </div>
    </div>

    <div v-if="detail.storageProfileLabel || detail.gitBranch || detail.archived || (detail.threadKind && detail.threadKind !== 'user') || (detail.clientChannel === 'cli' && headerStyle !== 'trajectory-strip')" class="reader-session-badges">
      <UiBadge v-if="detail.storageProfileLabel" tone="secondary" shape="soft">
        {{ detail.storageProfileLabel }}
      </UiBadge>
      <UiBadge v-if="detail.gitBranch" tone="secondary" shape="soft" tabular>
        <UiIcon name="branch" :size="13" />
        {{ detail.gitBranch }}
      </UiBadge>
      <UiBadge v-if="detail.clientChannel === 'cli'" tone="secondary" shape="soft">
        <UiIcon name="terminal" :size="13" />
        {{ detail.clientChannelLabel || "CLI" }}
      </UiBadge>
      <UiBadge v-if="detail.archived" tone="tertiary" shape="soft">
        <UiIcon name="archive" :size="13" />
        已归档
      </UiBadge>
      <UiBadge v-if="detail.threadKind && detail.threadKind !== 'user'" tone="secondary" shape="soft">
        {{ detail.threadKindLabel || (detail.threadKind === "guardian" ? "Guardian 审查" : "子代理会话") }}
      </UiBadge>
    </div>

    <div v-if="headerStyle === 'document-brief'" class="reader-stats-strip">
      <div class="reader-stat-cell">
        <span class="reader-stat-label">问答轮次</span>
        <span class="reader-stat-value md3e-tabular">{{ detail.stats.turnCount }}</span>
      </div>
      <div class="reader-stat-cell">
        <span class="reader-stat-label">Token 总量</span>
        <span class="reader-stat-value md3e-tabular">{{ detail.stats.totalTokens.toLocaleString() }}</span>
        <UiProgress
          v-if="tokenDistribution.segments.length > 0"
          :segments="tokenDistribution.segments"
          :label="`输入 ${detail.stats.userTokens.toLocaleString()} 回复 ${detail.stats.modelTokens.toLocaleString()} 思考 ${detail.stats.thoughtTokens.toLocaleString()}`"
        />
      </div>
      <div v-if="showToolStats" class="reader-stat-cell">
        <span class="reader-stat-label">工具操作</span>
        <span class="reader-stat-value md3e-tabular">{{ detail.stats.toolCallCount ?? 0 }}</span>
        <span class="reader-stat-sub md3e-tabular">{{ detail.segmentCount ?? 1 }} 个分段</span>
      </div>
      <div class="reader-stat-cell">
        <span class="reader-stat-label">思考覆盖</span>
        <span class="reader-stat-value md3e-tabular">{{ detail.stats.thoughtCount }} / {{ detail.stats.modelMessageCount }}</span>
        <span v-if="detail.stats.thoughtTokens > 0" class="reader-stat-sub md3e-tabular">{{ tokenDistribution.thoughtShare }}% Token</span>
      </div>
      <div v-if="showGroundingStats" class="reader-stat-cell">
        <span class="reader-stat-label">联网溯源</span>
        <span class="reader-stat-value md3e-tabular">{{ detail.stats.groundingCount }}</span>
        <span v-if="detail.stats.attachmentCount > 0" class="reader-stat-sub md3e-tabular">附件 {{ detail.stats.attachmentCount }}</span>
      </div>
    </div>

    <div v-if="detail.meta.tags.length > 0" class="reader-badges">
      <UiBadge v-for="tag in detail.meta.tags" :key="tag" tone="secondary" shape="soft">#{{ tag }}</UiBadge>
    </div>

    <div v-if="detail.meta.note" class="reader-note-banner">
      <strong>个人批注：</strong>{{ detail.meta.note }}
    </div>

    <UiDisclosure
      v-if="detail.systemInstruction"
      v-model:open="sysInstOpen"
      class="system-instruction-disclosure"
    >
      <template #summary>
        <div class="md3e-disclosure-summary-title">
          <UiIcon name="info" :size="16" />
          <span class="md3e-disclosure-text-pair">
            <span>系统提示词</span>
            <span class="md3e-disclosure-sub md3e-tabular">{{ detail.systemInstruction.length }} 字符</span>
          </span>
        </div>
      </template>
      <div style="white-space: pre-wrap; font-size: 14px; line-height: 1.7">{{ detail.systemInstruction }}</div>
    </UiDisclosure>
  </UiCard>
</template>
