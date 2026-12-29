<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
import { PRODUCT, resolveProductLogoUrl } from "../../shared/product";
import type { SourcePluginSummary } from "../../shared/types";
import { UiAvatar, UiIcon, UiIconButton, UiNavItem } from "./ui";

const props = defineProps<{
  plugins: SourcePluginSummary[];
  activeSourceId: string;
  canToggleMaster: boolean;
  masterOpen: boolean;
  hasUpgradeNotice?: boolean;
}>();

const emit = defineEmits<{
  openAbout: [];
  toggleMaster: [];
  openPlugins: [];
  openAppearance: [];
}>();

const route = useRoute();
const router = useRouter();

function selectSource(sourceId: string) {
  if (sourceId === props.activeSourceId && route.name !== "reader") return;
  void router.push(`/source/${sourceId}`);
}

function shortSourceLabel(name: string): string {
  if (name.length <= 7) return name;
  if (/^antigravity$/i.test(name)) return "AGY";
  if (/^ai\s*studio$/i.test(name)) return "Studio";
  return name.slice(0, 6);
}
</script>

<template>
  <aside
    aria-label="对话来源导航轨"
    class="app-source-rail"
    data-ui-optic="rail"
  >
    <div class="source-rail-top">
      <div class="source-rail-brand-slot">
        <UiIconButton
          variant="bare"
          class="brand brand-about-btn brand-icon-only source-rail-brand"
          data-tour-anchor="brand"
          :title="`关于${PRODUCT.productName}`"
          :aria-label="`关于${PRODUCT.productName}`"
          @click="emit('openAbout')"
        >
          <span class="brand-logo-wrap">
            <img
              :src="resolveProductLogoUrl(PRODUCT)"
              alt=""
              width="32"
              height="32"
              class="brand-logo-mark source-rail-logo"
              aria-hidden="true"
            />
            <span
              v-if="hasUpgradeNotice"
              class="brand-upgrade-dot"
              aria-label="本版有新功能更新"
            />
          </span>
        </UiIconButton>
      </div>

      <UiIconButton
        v-if="canToggleMaster && plugins.length > 0"
        variant="ghost"
        size="sm"
        class="source-rail-util-btn"
        :active="masterOpen"
        :title="masterOpen ? '收起会话列表栏 (Ctrl + B)' : '展开会话列表栏 (Ctrl + B)'"
        :aria-label="masterOpen ? '收起会话列表栏' : '展开会话列表栏'"
        @click="emit('toggleMaster')"
      >
        <UiIcon name="list" :size="18" />
      </UiIconButton>

      <span v-if="plugins.length > 0" class="source-rail-divider" aria-hidden="true" />

      <nav
        v-if="plugins.length > 0"
        aria-label="已启用数据源"
        class="source-rail-list"
        data-tour-anchor="sources"
      >
        <UiNavItem
          v-for="(p, idx) in plugins"
          :key="p.id"
          variant="icon"
          :active="p.id === activeSourceId"
          class="source-rail-item"
          :title="idx < 9 ? `${p.name} (Alt + ${idx + 1})` : p.name"
          :aria-label="p.name"
          @click="selectSource(p.id)"
        >
          <span class="source-rail-indicator" aria-hidden="true" />
          <span class="source-rail-pill">
            <UiAvatar kind="plugin" :plugin-id="p.id" :size="20" />
          </span>
          <span class="source-rail-label">{{ shortSourceLabel(p.name) }}</span>
        </UiNavItem>
      </nav>
    </div>

    <div class="source-rail-bottom">
      <UiIconButton
        variant="ghost"
        size="sm"
        class="source-rail-util-btn"
        :data-tour-anchor="plugins.length === 0 ? 'sources' : undefined"
        title="插件中心"
        aria-label="插件中心"
        @click="emit('openPlugins')"
      >
        <UiIcon name="puzzle" :size="18" />
      </UiIconButton>
      <UiIconButton
        variant="ghost"
        size="sm"
        class="source-rail-util-btn"
        data-tour-anchor="settings"
        title="设置"
        aria-label="设置"
        @click="emit('openAppearance')"
      >
        <UiIcon name="settings" :size="18" />
      </UiIconButton>
    </div>
  </aside>
</template>
