<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { PRODUCT } from "../../shared/product";
import { useReaderExport } from "../composables/useReaderExport";
import { useHeaderContext } from "../stores/header-context";
import { useSourcesStore } from "../stores/sources";
import { useTheme } from "../theme/plugin";
import ReaderExportMenu from "./reader/ReaderExportMenu.vue";
import { UiButton, UiIcon, UiIconButton } from "./ui";

defineProps<{
  updateNoticeLabel?: string;
  updateNoticeTone?: "primary" | "success";
  updateNoticeTitle?: string;
  onOpenUpdate?: () => void;
  onOpenSearch: () => void;
  onOpenQueue: () => void;
  onOpenMcp: () => void;
}>();

const route = useRoute();
const router = useRouter();
const sources = useSourcesStore();
const theme = useTheme();
const { overviewState, readerState } = useHeaderContext();
const readerExport = useReaderExport();

const activeSourceId = computed(() => {
  if (typeof route.params.sourceId === "string" && route.params.sourceId) {
    return route.params.sourceId;
  }
  return sources.preferredSourceId.value;
});

const activePlugin = computed(() =>
  activeSourceId.value ? sources.getPlugin(activeSourceId.value) : undefined,
);

const isReaderRoute = computed(() => route.name === "reader");

const mcpStatus = computed(() => sources.state.mcpStatus);
const mcpEnabled = computed(() => Boolean(mcpStatus.value?.config.enabled));
const mcpSourceCount = computed(
  () => mcpStatus.value?.effectiveSources.length ?? 0,
);
const mcpDriftedCount = computed(() =>
  Object.values(sources.state.clientConnections?.clients ?? {}).filter(
    (c) => c.healthState === "drifted",
  ).length,
);
const mcpNeedsReloadCount = computed(() =>
  Object.values(sources.state.clientConnections?.clients ?? {}).filter(
    (c) => c.healthState === "needs_reload",
  ).length,
);
const mcpRestartingClients = computed(() =>
  Object.values(sources.state.clientConnections?.clients ?? {}).filter(
    (c) => c.restarting === true,
  ),
);
const mcpRestartingCount = computed(() => mcpRestartingClients.value.length);
const mcpAttentionCount = computed(
  () => mcpDriftedCount.value + mcpNeedsReloadCount.value + mcpRestartingCount.value,
);
const mcpStateClass = computed(() => {
  if (!mcpEnabled.value) return "is-off";
  return mcpSourceCount.value === 0 || mcpAttentionCount.value > 0 ? "is-warn" : "is-on";
});
const mcpIconName = computed(() =>
  mcpEnabled.value && mcpSourceCount.value > 0 && mcpAttentionCount.value === 0 ? "link" : "link-off",
);
const mcpTooltip = computed(() => {
  if (!mcpEnabled.value) return "MCP 服务：已关闭（点击开启并配置）";
  if (mcpSourceCount.value === 0) return "MCP 服务：已开启（待勾选授权数据源）";
  if (mcpDriftedCount.value > 0) {
    return `MCP 服务：${mcpDriftedCount.value} 个客户端配置已失效，建议立即修复`;
  }
  if (mcpNeedsReloadCount.value > 0) {
    return `MCP 服务：${mcpNeedsReloadCount.value} 个助手需强制重启以生效`;
  }
  if (mcpRestartingCount.value > 0) {
    if (mcpRestartingCount.value === 1) {
      const first = mcpRestartingClients.value[0];
      const label = sources.getPlugin(first.harness)?.name || first.harness;
      return `MCP 服务：正在等待 ${label} 完成启动连接…`;
    }
    return `MCP 服务：正在等待 ${mcpRestartingCount.value} 个助手完成启动连接…`;
  }
  return `MCP 服务：运行中（已授权 ${mcpSourceCount.value} 个数据源）`;
});

const queueHintText = computed(() => {
  const review = sources.needsReviewCount.value;
  const standby = sources.standbyCount.value;
  const pending = sources.pendingQueueCount.value;
  if (review > 0) {
    return `${review} 条已暂停需确认，共 ${pending} 个任务`;
  }
  if (standby > 0 && pending > 0) return `${standby} 个待命、${pending} 个任务`;
  if (standby > 0) return `${standby} 个待命会话`;
  if (pending > 0) return `${pending} 个进行中任务`;
  return "全局协作与任务队列（空闲）";
});

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens.toLocaleString();
}

function toggleQuickVariant() {
  const next = theme.resolvedVariant.value === "dark" ? "light" : "dark";
  theme.setPreference(next);
}
</script>

<template>
  <header class="app-header">
    <div class="app-container app-header-inner">
      <div class="header-left">
        <template v-if="!isReaderRoute">
          <span class="header-context-title">
            {{ activePlugin?.name || PRODUCT.productName }}
          </span>

          <UiButton
            v-if="activePlugin && (overviewState.activeCount > 0 || overviewState.totalTurns > 0)"
            variant="bare"
            class="header-overview-stats md3e-tabular"
            :class="{
              'is-interactive': overviewState.hasAnalytics,
              'is-open': overviewState.analyticsOpen,
            }"
            :aria-expanded="overviewState.hasAnalytics ? overviewState.analyticsOpen : undefined"
            :title="
              overviewState.hasAnalytics
                ? overviewState.analyticsOpen
                  ? '收起统计分布'
                  : '展开统计分布'
                : undefined
            "
            @click="overviewState.hasAnalytics && overviewState.onToggleAnalytics?.()"
          >
            <span>
              <strong class="overview-stat-num">{{ overviewState.activeCount.toLocaleString() }}</strong> 个会话
            </span>
            <span class="reader-meta-divider" aria-hidden="true" />
            <span>
              <strong class="overview-stat-num">{{ overviewState.totalTurns.toLocaleString() }}</strong> 轮
            </span>
            <template v-if="overviewState.totalTokens > 0">
              <span class="reader-meta-divider" aria-hidden="true" />
              <span>
                <strong class="overview-stat-num">{{ formatCompactTokens(overviewState.totalTokens) }}</strong> Token
              </span>
            </template>
            <UiIcon
              v-if="overviewState.hasAnalytics"
              name="chevron-down"
              :size="14"
              class="md3e-disclosure-chevron header-stats-chevron"
            />
          </UiButton>
        </template>

        <template v-else>
          <UiIconButton
            variant="bare"
            class="header-back-btn"
            :title="`返回 ${activePlugin?.name || '总览'}`"
            aria-label="返回总览"
            @click="router.push(activeSourceId ? `/source/${activeSourceId}` : '/')"
          >
            <UiIcon name="arrow-left" :size="18" />
          </UiIconButton>

          <UiButton
            v-if="readerState.title"
            variant="bare"
            class="header-reader-title-btn"
            :class="{ 'is-visible': readerState.titleVisible }"
            :tabindex="readerState.titleVisible ? 0 : -1"
            :aria-hidden="!readerState.titleVisible"
            :title="readerState.titleVisible ? `回到顶部：${readerState.title}` : undefined"
            @click="readerState.onScrollTop?.()"
          >
            <span class="header-reader-title-text">{{ readerState.title }}</span>
          </UiButton>

          <ReaderExportMenu
            v-if="readerState.titleVisible && readerExport.canExport.value"
            align="start"
            compact
          />
        </template>
      </div>

      <div class="header-drag-spacer" aria-hidden="true" />

      <div class="header-right">
        <UiButton
          variant="bare"
          class="header-search-pill"
          data-tour-anchor="search"
          title="全局全文搜索 (Ctrl+K)"
          aria-label="全局全文搜索 (Ctrl+K)"
          @click="onOpenSearch"
        >
          <UiIcon name="search" :size="16" />
          <span class="header-search-label">搜索对话</span>
          <kbd class="header-kbd header-shortcut-badge">Ctrl K</kbd>
        </UiButton>

        <UiButton
          v-if="updateNoticeLabel && onOpenUpdate"
          variant="bare"
          class="header-update-btn md3e-tabular"
          :class="updateNoticeTone === 'success' ? 'is-ready' : 'is-available'"
          :title="updateNoticeTitle || updateNoticeLabel"
          :aria-label="updateNoticeTitle || updateNoticeLabel"
          @click="onOpenUpdate"
        >
          <UiIcon
            :name="updateNoticeTone === 'success' ? 'update' : 'download'"
            :size="15"
          />
          <span>{{ updateNoticeLabel }}</span>
        </UiButton>

        <div class="header-dock" role="toolbar" aria-label="系统与外观控制">
          <UiIconButton
            variant="bare"
            class="header-dock-icon-btn header-queue-btn"
            data-tour-anchor="queue"
            :aria-label="`全局协作与任务队列：${queueHintText}`"
            @click="onOpenQueue"
          >
            <UiIcon name="tasks" :size="16" />
            <span
              v-if="sources.activeCollabCount.value > 0"
              class="header-queue-badge"
              :class="{ 'is-alert': sources.needsReviewCount.value > 0 }"
            >
              {{ sources.activeCollabCount.value }}
            </span>
            <span class="header-tooltip" role="tooltip">{{ queueHintText }}</span>
          </UiIconButton>

          <UiButton
            variant="bare"
            class="header-mcp-btn"
            data-tour-anchor="mcp"
            :class="mcpStateClass"
            :title="mcpTooltip"
            @click="onOpenMcp"
          >
            <UiIcon :name="mcpIconName" :size="15" />
            <span>助手连接</span>
          </UiButton>

          <UiIconButton
            variant="bare"
            class="header-dock-icon-btn"
            :title="
              theme.resolvedVariant.value === 'dark'
                ? '切换为浅色模式'
                : '切换为深色模式'
            "
            aria-label="切换明暗模式"
            @click="toggleQuickVariant"
          >
            <UiIcon
              :name="theme.resolvedVariant.value === 'dark' ? 'sun' : 'moon'"
              :size="17"
            />
          </UiIconButton>
        </div>
      </div>
    </div>
  </header>
</template>
