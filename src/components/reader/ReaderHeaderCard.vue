<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { isScratchConversation } from "../../../shared/scratch-workspace";
import type { ConversationDetail, ExporterOptionSpec, ExporterPluginSummary, SourcePluginSummary } from "../../../shared/types";
import { useAppToasts } from "../../composables/useAppToasts";
import { runExporterPlugin } from "../../lib/api";
import { launchExternalUri, resolveExternalOpenAction } from "../../lib/external-open";
import { formatDateTime } from "../../lib/format";
import { writeClipboard } from "../../lib/markdown";
import { useSourcesStore } from "../../stores/sources";
import {
  UiAlert,
  UiAvatar,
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

export interface SharedExportContentOptions {
  includeThoughts: boolean;
  includeGrounding: boolean;
  includeMetadata: boolean;
}

const SHARED_EXPORT_OPTION_SPECS: ReadonlyArray<{
  key: keyof SharedExportContentOptions;
  label: string;
}> = [
  { key: "includeThoughts", label: "包含思考过程" },
  { key: "includeGrounding", label: "包含联网溯源" },
  { key: "includeMetadata", label: "包含模型与时间元信息" },
];
const SHARED_EXPORT_OPTION_KEYS = new Set<string>(SHARED_EXPORT_OPTION_SPECS.map((o) => o.key));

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
const openPluginsDialog = inject<() => void>("openPluginsDialog", () => {});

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
const exportMenuOpen = ref(false);
const moreMenuOpen = ref(false);
const exportBusy = ref(false);
const exportError = ref("");
const sharedExportOptions = reactive<SharedExportContentOptions>({
  includeThoughts: true,
  includeGrounding: true,
  includeMetadata: true,
});
const exporterOptions = reactive<Record<string, Record<string, boolean>>>({});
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

function ensureExporterOptionDefaults(exporter: ExporterPluginSummary): Record<string, boolean> {
  let state = exporterOptions[exporter.id];
  if (!state) { state = {}; exporterOptions[exporter.id] = state; }
  for (const opt of exporter.exporterSpec.options ?? []) {
    if (typeof state[opt.key] !== "boolean") state[opt.key] = opt.defaultValue;
  }
  return state;
}

function getExporterOption(exporter: ExporterPluginSummary, opt: ExporterOptionSpec): boolean {
  return ensureExporterOptionDefaults(exporter)[opt.key] ?? opt.defaultValue;
}

function toggleExporterOption(exporter: ExporterPluginSummary, opt: ExporterOptionSpec): void {
  const state = ensureExporterOptionDefaults(exporter);
  state[opt.key] = !(state[opt.key] ?? opt.defaultValue);
}

function toggleExportMenu(): void {
  exportMenuOpen.value = !exportMenuOpen.value;
  if (exportMenuOpen.value && sources.state.packages.length === 0) void sources.loadPackages();
}

function extraOptionsForExporter(exporter: ExporterPluginSummary): ExporterOptionSpec[] {
  return (exporter.exporterSpec.options ?? []).filter((opt) => !SHARED_EXPORT_OPTION_KEYS.has(opt.key));
}

const extraExporterOptionGroups = computed(() =>
  sources.exporters.value
    .map((exporter) => ({
      exporter,
      options: extraOptionsForExporter(exporter),
    }))
    .filter((group) => group.options.length > 0),
);

function toggleSharedExportOption(key: keyof SharedExportContentOptions): void {
  sharedExportOptions[key] = !sharedExportOptions[key];
}

function triggerPdfExport(): void {
  exportMenuOpen.value = false;
  emit("print", { ...sharedExportOptions });
}

async function executeExporter(exporter: ExporterPluginSummary): Promise<void> {
  if (exportBusy.value) return;
  exportBusy.value = true;
  exportError.value = "";
  const defaults = ensureExporterOptionDefaults(exporter);
  const options: Record<string, boolean> = {};
  for (const opt of exporter.exporterSpec.options ?? []) {
    if (opt.key in sharedExportOptions) {
      options[opt.key] = Boolean(sharedExportOptions[opt.key as keyof SharedExportContentOptions]);
    } else {
      options[opt.key] = Boolean(defaults[opt.key] ?? opt.defaultValue);
    }
  }
  try {
    const payload = sources.isLocalOverlay(props.detail.source, props.detail.id)
      ? { detail: props.detail, options }
      : { source: props.detail.source, conversationId: props.detail.id, options };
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

watch(() => props.detail.id, () => {
  moreMenuOpen.value = false;
  exportMenuOpen.value = false;
  exportError.value = "";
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

        <UiButton
          v-if="canCreateAny"
          :variant="externalOpenAction ? 'ghost' : 'tonal'"
          :tone="externalOpenAction ? 'primary' : 'neutral'"
          size="sm"
          @click="emit('openCreateFromRef')"
        >
          <UiIcon name="plus" :size="15" />
          <span>引用并新建对话</span>
        </UiButton>

        <UiFlyout
          :open="exportMenuOpen"
          direction="down"
          align="end"
          :surface-style="{ right: '0', top: 'calc(100% + 6px)', minWidth: '248px' }"
          @close="exportMenuOpen = false"
        >
          <template #anchor>
            <UiButton
              variant="ghost"
              tone="primary"
              :disabled="exportBusy || pdfExporting"
              :aria-expanded="exportMenuOpen"
              aria-haspopup="menu"
              @click="toggleExportMenu"
            >
              <UiIcon name="download" :size="15" />
              <span>{{ exportBusy || pdfExporting ? "导出中…" : "导出" }}</span>
            </UiButton>
          </template>
          <UiMenuItem
            v-for="exporter in sources.exporters.value"
            :key="exporter.id"
            :disabled="exportBusy || pdfExporting"
            @click="executeExporter(exporter)"
          >
            <UiAvatar kind="plugin" :plugin-id="exporter.id" :size="16" />
            <span>{{ exporter.exporterSpec.label }}</span>
          </UiMenuItem>
          <UiMenuItem :disabled="exportBusy || pdfExporting" @click="triggerPdfExport">
            <UiIcon name="document" :size="15" />
            <span>导出 PDF (.pdf)</span>
          </UiMenuItem>

          <div class="md3e-menu-divider" />
          <div class="md3e-menu-group">导出选项</div>
          <UiMenuItem
            v-for="opt in SHARED_EXPORT_OPTION_SPECS"
            :key="opt.key"
            role="menuitemcheckbox"
            :checked="sharedExportOptions[opt.key]"
            :disabled="exportBusy || pdfExporting"
            @click.stop="toggleSharedExportOption(opt.key)"
          >
            <span>{{ opt.label }}</span>
          </UiMenuItem>

          <template v-for="group in extraExporterOptionGroups" :key="`extra-${group.exporter.id}`">
            <div class="md3e-menu-divider" />
            <div class="md3e-menu-group">{{ group.exporter.name }} 选项</div>
            <UiMenuItem
              v-for="opt in group.options"
              :key="`${group.exporter.id}:${opt.key}`"
              role="menuitemcheckbox"
              :checked="getExporterOption(group.exporter, opt)"
              :disabled="exportBusy || pdfExporting"
              @click.stop="toggleExporterOption(group.exporter, opt)"
            >
              <span>{{ opt.label }}</span>
            </UiMenuItem>
          </template>

          <div class="md3e-menu-divider" />
          <UiMenuItem @click="exportMenuOpen = false; openPluginsDialog()">
            <UiIcon name="puzzle" :size="15" />
            <span>管理导出格式插件…</span>
          </UiMenuItem>
        </UiFlyout>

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
    </div>

    <UiAlert v-if="exportError" tone="error" role="status" closable close-label="关闭导出错误提示" @close="exportError = ''">
      {{ exportError }}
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

    <div v-if="detail.storageProfileLabel || detail.gitBranch || detail.archived || (detail.threadKind && detail.threadKind !== 'user') || detail.clientChannel === 'cli'" class="reader-codex-meta-row">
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

    <div class="reader-stats-strip">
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
