<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { PRODUCT } from "../../shared/product";
import { writeClipboard } from "../lib/markdown";
import { useHeaderContext } from "../stores/header-context";
import { useSourcesStore } from "../stores/sources";
import { useTheme } from "../theme/plugin";
import { UiAvatar, UiButton, UiChip, UiIcon, UiIconButton, UiMenuItem } from "./ui";

defineProps<{
  hasUpgradeNotice?: boolean;
  updateNoticeLabel?: string;
  updateNoticeTone?: "primary" | "success";
  updateNoticeTitle?: string;
  onOpenUpdate?: () => void;
  onOpenAbout: () => void;
  onOpenSearch: () => void;
  onOpenPlugins: () => void;
  onOpenQueue: () => void;
  onOpenMcp: () => void;
  onOpenAppearance: () => void;
}>();

const route = useRoute();
const router = useRouter();
const sources = useSourcesStore();
const theme = useTheme();
const { overviewState, readerState } = useHeaderContext();

const menuOpen = ref(false);
const switcherRef = ref<HTMLElement | null>(null);
const pathCopied = ref(false);
let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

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

const effectiveArchiveDir = computed(
  () => overviewState.archiveDir || overviewState.rootDir || activePlugin.value?.rootDir || "",
);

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

function handlePathCapsuleClick() {
  const dir = effectiveArchiveDir.value;
  if (!dir) {
    overviewState.onOpenDir?.();
    return;
  }
  void writeClipboard(dir).then(() => {
    pathCopied.value = true;
    if (copyResetTimer) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      pathCopied.value = false;
      copyResetTimer = null;
    }, 1800);
  });
}

function selectSource(sourceId: string) {
  menuOpen.value = false;
  void router.push(`/source/${sourceId}`);
}

function openPluginManager(openFn: () => void) {
  menuOpen.value = false;
  openFn();
}

function toggleQuickVariant() {
  const next = theme.resolvedVariant.value === "dark" ? "light" : "dark";
  theme.setPreference(next);
}

function onDocumentClick(event: MouseEvent) {
  if (!menuOpen.value) return;
  const el = switcherRef.value;
  if (el && !el.contains(event.target as Node)) {
    menuOpen.value = false;
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && menuOpen.value) {
    menuOpen.value = false;
  }
}

onMounted(() => {
  document.addEventListener("click", onDocumentClick);
  window.addEventListener("keydown", onKeyDown);
});

onBeforeUnmount(() => {
  if (copyResetTimer) clearTimeout(copyResetTimer);
  document.removeEventListener("click", onDocumentClick);
  window.removeEventListener("keydown", onKeyDown);
});
</script>

<template>
  <header class="app-header">
    <div class="app-container app-header-inner">
      <div class="header-left">
        <template v-if="!isReaderRoute">
          <UiIconButton
            variant="bare"
            class="brand brand-about-btn brand-icon-only"
            data-tour-anchor="brand"
            :title="`关于${PRODUCT.productName}`"
            :aria-label="`关于${PRODUCT.productName}`"
            @click="onOpenAbout"
          >
            <span class="brand-logo-wrap">
              <img
                src="/logo.png"
                alt=""
                width="34"
                height="34"
                class="brand-logo-mark"
                aria-hidden="true"
              />
              <span
                v-if="hasUpgradeNotice"
                class="brand-upgrade-dot"
                aria-label="本版有新功能更新"
              />
            </span>
          </UiIconButton>
        </template>
        <UiIconButton
          v-else
          variant="bare"
          class="header-back-btn"
          :title="`返回 ${activePlugin?.name || '列表'}`"
          aria-label="返回列表"
          @click="router.push(activeSourceId ? `/source/${activeSourceId}` : '/')"
        >
          <UiIcon name="arrow-left" :size="18" />
        </UiIconButton>

        <div ref="switcherRef" class="source-switcher-wrap">
          <UiChip
            variant="stat"
            class="source-switcher-trigger"
            data-tour-anchor="sources"
            :aria-expanded="menuOpen"
            aria-haspopup="menu"
            @click="menuOpen = !menuOpen"
          >
            <UiAvatar kind="plugin" :plugin-id="activePlugin?.id" :size="16" />
            <span>{{ activePlugin?.name || "数据源" }}</span>
            <UiIcon name="chevron-down" :size="15" />
          </UiChip>

          <Transition name="md3e-menu">
            <div
              v-if="menuOpen"
              class="source-dropdown-menu"
              role="menu"
              aria-label="切换数据源"
            >
              <div class="source-dropdown-caption">已启用数据源</div>
              <UiMenuItem
                v-for="plugin in sources.enabledPlugins.value"
                :key="plugin.id"
                variant="bare"
                role="menuitem"
                class="source-dropdown-item"
                :active="activeSourceId === plugin.id"
                @click="selectSource(plugin.id)"
              >
                <UiAvatar kind="plugin" :plugin-id="plugin.id" :size="16" />
                <span class="source-dropdown-name">{{ plugin.name }}</span>
                <span class="source-dropdown-check" aria-hidden="true">
                  <UiIcon
                    v-if="activeSourceId === plugin.id"
                    name="check"
                    :size="15"
                  />
                </span>
              </UiMenuItem>

              <div
                v-if="sources.enabledPlugins.value.length === 0"
                class="source-dropdown-empty"
              >
                当前未启用任何数据源插件
              </div>

              <div class="source-dropdown-divider" />

              <UiMenuItem
                variant="bare"
                role="menuitem"
                class="source-dropdown-item source-dropdown-manage"
                @click="openPluginManager(onOpenPlugins)"
              >
                <UiIcon name="puzzle" :size="16" />
                <span class="source-dropdown-name">插件中心…</span>
              </UiMenuItem>
            </div>
          </Transition>
        </div>

        <template v-if="!isReaderRoute && activePlugin">
          <UiButton
            v-if="overviewState.activeCount > 0 || overviewState.totalTurns > 0"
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

          <UiChip
            variant="capsule"
            class="hero-path-slot header-path-capsule"
            :title="
              effectiveArchiveDir
                ? pathCopied
                  ? '已复制路径'
                  : `点击复制目录路径：${effectiveArchiveDir}`
                : '点击指定本地会话文件夹'
            "
            @click="handlePathCapsuleClick"
          >
            <UiIcon name="folder" :size="14" />
            <span class="hero-path-text">
              {{
                effectiveArchiveDir ||
                (overviewState.refreshing ? "正在读取目录..." : "指定会话目录")
              }}
            </span>
            <UiIcon
              v-if="effectiveArchiveDir"
              :name="pathCopied ? 'check' : 'copy'"
              :size="13"
            />
          </UiChip>
        </template>

        <UiButton
          v-else-if="isReaderRoute && readerState.title"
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
            <span>MCP</span>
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

          <UiIconButton
            variant="bare"
            class="header-dock-icon-btn"
            data-tour-anchor="settings"
            title="设置"
            aria-label="设置"
            @click="onOpenAppearance"
          >
            <UiIcon name="settings" :size="17" />
          </UiIconButton>
        </div>
      </div>
    </div>
  </header>
</template>
