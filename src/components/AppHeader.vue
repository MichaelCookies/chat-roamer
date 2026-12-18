<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { PRODUCT } from "../../shared/product";
import { useSourcesStore } from "../stores/sources";
import { useTheme } from "../theme/plugin";
import AppIcon from "./AppIcon.vue";
import PluginIcon from "./PluginIcon.vue";

defineProps<{
  hasUpgradeNotice?: boolean;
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

const menuOpen = ref(false);
const switcherRef = ref<HTMLElement | null>(null);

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
const mcpStateClass = computed(() => {
  if (!mcpEnabled.value) return "is-off";
  return mcpSourceCount.value === 0 || mcpDriftedCount.value > 0 ? "is-warn" : "is-on";
});
const mcpIconName = computed(() =>
  mcpEnabled.value && mcpSourceCount.value > 0 && mcpDriftedCount.value === 0 ? "link" : "link-off",
);
const mcpTooltip = computed(() => {
  if (!mcpEnabled.value) return "MCP 服务：已关闭（点击开启并配置）";
  if (mcpSourceCount.value === 0) return "MCP 服务：已开启（待勾选授权数据源）";
  if (mcpDriftedCount.value > 0) {
    return `MCP 服务：${mcpDriftedCount.value} 个客户端配置已漂移，建议重新同步`;
  }
  return `MCP 服务：运行中（已授权 ${mcpSourceCount.value} 个数据源）`;
});

const queueHintText = computed(() => {
  const standby = sources.standbyCount.value;
  const pending = sources.pendingQueueCount.value;
  if (standby > 0 && pending > 0) return `${standby} 个待命、${pending} 个任务`;
  if (standby > 0) return `${standby} 个待命会话`;
  if (pending > 0) return `${pending} 个进行中任务`;
  return "全局协作与任务队列（空闲）";
});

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
  document.removeEventListener("click", onDocumentClick);
  window.removeEventListener("keydown", onKeyDown);
});
</script>

<template>
  <header class="app-header">
    <div class="app-container app-header-inner">
      <div class="header-left">
        <template v-if="!isReaderRoute">
          <button
            type="button"
            class="brand brand-about-btn"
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
            <span class="brand-title-text">{{ PRODUCT.productName }}</span>
          </button>
        </template>
        <RouterLink
          v-else
          :to="activeSourceId ? `/source/${activeSourceId}` : '/'"
          class="header-back-btn"
          :title="`返回 ${activePlugin?.name || '列表'}`"
          aria-label="返回列表"
        >
          <AppIcon name="arrow-left" :size="18" />
        </RouterLink>

        <div ref="switcherRef" class="source-switcher-wrap">
          <button
            type="button"
            class="header-soft-pill source-switcher-trigger"
            data-tour-anchor="sources"
            :aria-expanded="menuOpen"
            aria-haspopup="menu"
            @click="menuOpen = !menuOpen"
          >
            <PluginIcon :plugin-id="activePlugin?.id" :size="16" />
            <span>{{ activePlugin?.name || "数据源" }}</span>
            <AppIcon name="chevron-down" :size="15" />
          </button>

          <Transition name="md3e-menu">
            <div
              v-if="menuOpen"
              class="source-dropdown-menu"
              role="menu"
              aria-label="切换数据源"
            >
              <div class="source-dropdown-caption">已启用数据源</div>
              <button
                v-for="plugin in sources.enabledPlugins.value"
                :key="plugin.id"
                type="button"
                role="menuitem"
                class="source-dropdown-item"
                :class="{ 'is-active': activeSourceId === plugin.id }"
                @click="selectSource(plugin.id)"
              >
                <PluginIcon :plugin-id="plugin.id" :size="16" />
                <span class="source-dropdown-name">{{ plugin.name }}</span>
                <span class="source-dropdown-check" aria-hidden="true">
                  <AppIcon
                    v-if="activeSourceId === plugin.id"
                    name="check"
                    :size="15"
                  />
                </span>
              </button>

              <div
                v-if="sources.enabledPlugins.value.length === 0"
                class="source-dropdown-empty"
              >
                当前未启用任何数据源插件
              </div>

              <div class="source-dropdown-divider" />

              <button
                type="button"
                role="menuitem"
                class="source-dropdown-item source-dropdown-manage"
                @click="openPluginManager(onOpenPlugins)"
              >
                <AppIcon name="puzzle" :size="16" />
                <span class="source-dropdown-name">插件中心…</span>
              </button>
            </div>
          </Transition>
        </div>
      </div>

      <button
        type="button"
        class="header-search-pill"
        data-tour-anchor="search"
        title="全局全文搜索 (Ctrl+K)"
        @click="onOpenSearch"
      >
        <AppIcon name="search" :size="16" />
        <span class="header-search-label">搜索对话与内容</span>
        <kbd class="header-kbd header-shortcut-badge">Ctrl K</kbd>
      </button>

      <div class="header-dock" role="toolbar" aria-label="系统与外观控制">
        <button
          type="button"
          class="header-dock-icon-btn header-queue-btn"
          data-tour-anchor="queue"
          :aria-label="`全局协作与任务队列：${queueHintText}`"
          @click="onOpenQueue"
        >
          <AppIcon name="tasks" :size="16" />
          <span
            v-if="sources.activeCollabCount.value > 0"
            class="header-queue-badge"
          >
            {{ sources.activeCollabCount.value }}
          </span>
          <span class="header-tooltip" role="tooltip">{{ queueHintText }}</span>
        </button>

        <button
          type="button"
          class="header-mcp-btn"
          data-tour-anchor="mcp"
          :class="mcpStateClass"
          :title="mcpTooltip"
          @click="onOpenMcp"
        >
          <AppIcon :name="mcpIconName" :size="15" />
          <span>MCP</span>
        </button>

        <button
          type="button"
          class="header-dock-icon-btn"
          :title="
            theme.resolvedVariant.value === 'dark'
              ? '切换为浅色模式'
              : '切换为深色模式'
          "
          aria-label="切换明暗模式"
          @click="toggleQuickVariant"
        >
          <AppIcon
            :name="theme.resolvedVariant.value === 'dark' ? 'sun' : 'moon'"
            :size="17"
          />
        </button>

        <button
          type="button"
          class="header-dock-icon-btn"
          data-tour-anchor="settings"
          title="设置"
          aria-label="设置"
          @click="onOpenAppearance"
        >
          <AppIcon name="settings" :size="17" />
        </button>
      </div>
    </div>
  </header>
</template>
