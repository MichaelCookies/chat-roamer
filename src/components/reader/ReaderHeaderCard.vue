<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { isScratchConversation } from "../../../shared/scratch-workspace";
import type { ConversationDetail, ExporterOptionSpec, ExporterPluginSummary, SourcePluginSummary } from "../../../shared/types";
import { useAppToasts } from "../../composables/useAppToasts";
import { runExporterPlugin } from "../../lib/api";
import { launchExternalUri, resolveExternalOpenAction } from "../../lib/external-open";
import { formatDateTime } from "../../lib/format";
import { writeClipboard } from "../../lib/markdown";
import { useSourcesStore } from "../../stores/sources";
import AppIcon from "../AppIcon.vue";
import AppSpinner from "../AppSpinner.vue";
import PluginIcon from "../PluginIcon.vue";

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
}>();

const emit = defineEmits<{
  openCreateFromRef: [];
  openSettings: [];
  openAutoCollab: [];
  stopStandby: [];
  print: [];
}>();

const sources = useSourcesStore();
const { pushToast } = useAppToasts();
const openPluginsDialog = inject<() => void>("openPluginsDialog", () => {});

const isScratchCwd = computed(() => isScratchConversation(props.detail));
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
const sysInstOpen = ref(false);
const cwdCopied = ref(false);
const exportMenuOpen = ref(false);
const moreMenuOpen = ref(false);
const exportBusy = ref(false);
const exportError = ref("");
const exporterOptions = reactive<Record<string, Record<string, boolean>>>({});
const exportAnchorRef = ref<HTMLElement | null>(null);
const moreAnchorRef = ref<HTMLElement | null>(null);
let titleResizeObserver: ResizeObserver | null = null;

const lastUpdatedText = computed(() => {
  const iso = props.detail.endedAt || props.detail.updatedAt || props.detail.lastActivityAt;
  const formatted = formatDateTime(iso);
  return formatted ? `最后更新于 ${formatted}` : "";
});

const tokenDistribution = computed(() => {
  const s = props.detail.stats;
  const total = Math.max(1, s.totalTokens);
  return {
    userPct: (s.userTokens / total) * 100,
    modelPct: (s.modelTokens / total) * 100,
    thoughtPct: (s.thoughtTokens / total) * 100,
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

async function executeExporter(exporter: ExporterPluginSummary): Promise<void> {
  if (exportBusy.value) return;
  exportBusy.value = true;
  exportError.value = "";
  const defaults = ensureExporterOptionDefaults(exporter);
  const options: Record<string, boolean> = {};
  for (const opt of exporter.exporterSpec.options ?? []) options[opt.key] = Boolean(defaults[opt.key] ?? opt.defaultValue);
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

function onPointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (exportMenuOpen.value && exportAnchorRef.value && target && !exportAnchorRef.value.contains(target)) exportMenuOpen.value = false;
  if (moreMenuOpen.value && moreAnchorRef.value && target && !moreAnchorRef.value.contains(target)) moreMenuOpen.value = false;
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  exportMenuOpen.value = false;
  moreMenuOpen.value = false;
}

watch(() => props.detail.id, () => {
  moreMenuOpen.value = false;
  exportMenuOpen.value = false;
  exportError.value = "";
  sysInstOpen.value = false;
  titleExpanded.value = false;
  titleOverflows.value = false;
});

watch([titleHeadingRef, () => props.detail.title], () => { void nextTick(attachTitleObserver); }, { immediate: true });
onMounted(() => {
  document.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("keydown", onKeyDown);
});
onBeforeUnmount(() => {
  titleResizeObserver?.disconnect();
  document.removeEventListener("pointerdown", onPointerDown);
  window.removeEventListener("keydown", onKeyDown);
});
</script>

<template>
  <section class="md3e-card md3e-card--shape-xl reader-header-card">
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
          <AppIcon name="chevron-down" :size="20" class="md3e-disclosure-chevron" :style="titleExpanded ? 'transform: rotate(180deg)' : ''" />
        </button>
      </div>

      <div class="reader-header-actions">
        <button
          v-if="externalOpenAction"
          type="button"
          class="md3e-btn md3e-btn--tonal md3e-btn--sm reader-external-open-btn"
          @click="openExternalClient"
        >
          <AppIcon name="external-link" :size="15" />
          <span>{{ externalOpenAction.label }}</span>
        </button>

        <button
          v-if="canCreateAny"
          type="button"
          :class="externalOpenAction ? 'reader-text-trigger is-primary' : 'md3e-btn md3e-btn--tonal md3e-btn--sm'"
          @click="emit('openCreateFromRef')"
        >
          <AppIcon name="plus" :size="15" />
          <span>引用并新建对话</span>
        </button>

        <div ref="exportAnchorRef" class="md3e-menu-anchor">
          <button
            type="button"
            class="reader-text-trigger is-primary"
            :disabled="exportBusy"
            :aria-expanded="exportMenuOpen"
            aria-haspopup="menu"
            @click="toggleExportMenu"
          >
            <AppIcon name="download" :size="15" />
            <span>{{ exportBusy ? "导出中…" : "导出" }}</span>
          </button>
          <Transition name="md3e-menu">
            <div v-if="exportMenuOpen" class="md3e-menu-surface is-vue-transition" style="right: 0; top: calc(100% + 6px); min-width: 248px" role="menu">
              <template v-for="exporter in sources.exporters.value" :key="exporter.id">
                <button type="button" class="md3e-menu-item" role="menuitem" :disabled="exportBusy" @click="executeExporter(exporter)">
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
                  <AppIcon v-if="getExporterOption(exporter, opt)" name="check" :size="15" style="margin-inline-start: auto; color: var(--m3-primary)" />
                </button>
                <div class="md3e-menu-divider" />
              </template>
              <template v-if="sources.exporters.value.length === 0">
                <div class="md3e-menu-group">当前无已启用的导出格式插件</div>
                <div class="md3e-menu-divider" />
              </template>
              <button type="button" class="md3e-menu-item" role="menuitem" @click="exportMenuOpen = false; emit('print')">
                <AppIcon name="download" :size="15" />
                <span>打印 / 另存为 PDF</span>
              </button>
              <button type="button" class="md3e-menu-item" role="menuitem" @click="exportMenuOpen = false; openPluginsDialog()">
                <AppIcon name="puzzle" :size="15" />
                <span>管理导出格式插件…</span>
              </button>
            </div>
          </Transition>
        </div>

        <div ref="moreAnchorRef" class="md3e-menu-anchor">
          <button type="button" class="reader-text-trigger" :aria-expanded="moreMenuOpen" aria-haspopup="menu" @click="moreMenuOpen = !moreMenuOpen">
            <span>更多选项</span>
            <AppIcon name="chevron-down" :size="15" />
          </button>
          <Transition name="md3e-menu">
            <div v-if="moreMenuOpen" class="md3e-menu-surface is-vue-transition" style="right: 0; top: calc(100% + 6px); min-width: 176px" role="menu">
              <button type="button" class="md3e-menu-item" role="menuitem" @click="moreMenuOpen = false; void sources.toggleStar(sourceId, detail.id)">
                <AppIcon :name="detail.meta.starred ? 'star' : 'star-outline'" :size="15" />
                <span>{{ detail.meta.starred ? "取消收藏" : "收藏" }}</span>
              </button>
              <button type="button" class="md3e-menu-item" role="menuitem" @click="moreMenuOpen = false; emit('openSettings')">
                <AppIcon name="tune" :size="15" />
                <span>参数与批注</span>
              </button>
            </div>
          </Transition>
        </div>
      </div>
    </div>

    <div class="reader-meta-line">
      <template v-if="isLocalAssistant">
        <span class="reader-status-inline" :class="{ 'is-running': isConversationRunning || isCurrentStandby }">
          <AppSpinner v-if="isConversationRunning" inline />
          <AppIcon v-else-if="isCurrentStandby" name="sparkles" :size="16" />
          <AppIcon v-else name="check-circle" :size="16" />
          <span>{{ statusLabel }}</span>
        </span>
        <template v-if="!isConversationRunning && (isCurrentStandby || hasQueuedStandby)">
          <button type="button" class="reader-text-trigger" @click="emit('openAutoCollab')">{{ isCurrentStandby ? "查看状态" : "查看口令" }}</button>
          <button type="button" class="reader-text-trigger" style="color: var(--m3-error)" :disabled="composerBusy" @click="emit('stopStandby')">
            {{ isCurrentStandby ? "结束待命" : "取消" }}
          </button>
        </template>
        <span v-if="lastUpdatedText" class="reader-meta-divider" />
      </template>
      <span v-if="lastUpdatedText" class="md3e-tabular">{{ lastUpdatedText }}</span>
    </div>

    <div v-if="exportError" class="md3e-alert md3e-alert--error" role="status">
      <span class="md3e-alert-text">{{ exportError }}</span>
      <button type="button" class="md3e-alert-close" aria-label="关闭导出错误提示" @click="exportError = ''">
        <AppIcon name="close" :size="15" />
      </button>
    </div>

    <div v-if="isScratchCwd" class="reader-folder-row">
      <span class="reader-folder-label">
        <AppIcon name="chat" :size="15" />
        <span>临时对话（无绑定工程目录）</span>
      </span>
    </div>
    <div v-else-if="detail.cwd" class="reader-folder-row">
      <span class="reader-folder-label">
        <AppIcon name="folder" :size="15" />
        <span>项目文件夹</span>
      </span>
      <button type="button" class="reader-folder-path" :title="cwdCopied ? '已复制项目文件夹路径' : '点击复制项目文件夹路径'" @click="copyCwd">
        <span>{{ detail.cwd }}</span>
        <AppIcon :name="cwdCopied ? 'check' : 'copy'" :size="13" />
      </button>
    </div>

    <div v-if="detail.storageProfileLabel || detail.gitBranch || detail.archived || (detail.threadKind && detail.threadKind !== 'user') || detail.clientChannel === 'cli'" class="reader-codex-meta-row">
      <span v-if="detail.storageProfileLabel" class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">
        {{ detail.storageProfileLabel }}
      </span>
      <span v-if="detail.gitBranch" class="md3e-badge md3e-badge--tone-secondary md3e-badge--mono md3e-badge--shape-soft">
        <AppIcon name="branch" :size="13" />
        {{ detail.gitBranch }}
      </span>
      <span v-if="detail.clientChannel === 'cli'" class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">
        <AppIcon name="terminal" :size="13" />
        {{ detail.clientChannelLabel || "CLI" }}
      </span>
      <span v-if="detail.archived" class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft">
        <AppIcon name="archive" :size="13" />
        已归档
      </span>
      <span v-if="detail.threadKind && detail.threadKind !== 'user'" class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">
        {{ detail.threadKindLabel || (detail.threadKind === "guardian" ? "Guardian 审查" : "子代理会话") }}
      </span>
    </div>

    <div class="reader-stats-strip">
      <div class="reader-stat-cell">
        <span class="reader-stat-label">问答轮次</span>
        <span class="reader-stat-value md3e-tabular">{{ detail.stats.turnCount }}</span>
      </div>
      <div class="reader-stat-cell">
        <span class="reader-stat-label">Token 总量</span>
        <span class="reader-stat-value md3e-tabular">{{ detail.stats.totalTokens.toLocaleString() }}</span>
        <div
          v-if="detail.stats.userTokens > 0 || detail.stats.modelTokens > 0 || detail.stats.thoughtTokens > 0"
          class="token-split-bar"
          :title="`输入 ${detail.stats.userTokens.toLocaleString()}  回复 ${detail.stats.modelTokens.toLocaleString()}  思考 ${detail.stats.thoughtTokens.toLocaleString()}`"
        >
          <span v-if="detail.stats.userTokens > 0" class="token-split-seg token-split-seg--user" :style="{ width: `${tokenDistribution.userPct}%` }" />
          <span v-if="detail.stats.modelTokens > 0" class="token-split-seg token-split-seg--model" :style="{ width: `${tokenDistribution.modelPct}%` }" />
          <span v-if="detail.stats.thoughtTokens > 0" class="token-split-seg token-split-seg--thought" :style="{ width: `${tokenDistribution.thoughtPct}%` }" />
        </div>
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
      <span v-for="tag in detail.meta.tags" :key="tag" class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">#{{ tag }}</span>
    </div>

    <div v-if="detail.meta.note" class="reader-note-banner">
      <strong>个人批注：</strong>{{ detail.meta.note }}
    </div>

    <div v-if="detail.systemInstruction" class="md3e-disclosure system-instruction-disclosure" :class="{ 'is-open': sysInstOpen }">
      <button type="button" class="md3e-disclosure-summary" :aria-expanded="sysInstOpen" @click="sysInstOpen = !sysInstOpen">
        <div class="md3e-disclosure-summary-title">
          <AppIcon name="info" :size="16" />
          <span class="md3e-disclosure-text-pair">
            <span>系统提示词</span>
            <span class="md3e-disclosure-sub md3e-tabular">{{ detail.systemInstruction.length }} 字符</span>
          </span>
        </div>
        <AppIcon name="chevron-down" :size="18" class="md3e-disclosure-chevron" />
      </button>
      <div class="md3e-collapse" :class="{ 'is-open': sysInstOpen }">
        <div class="md3e-collapse-inner">
          <div class="md3e-disclosure-body" style="white-space: pre-wrap; font-size: 14px; line-height: 1.7">{{ detail.systemInstruction }}</div>
        </div>
      </div>
    </div>
  </section>
</template>
