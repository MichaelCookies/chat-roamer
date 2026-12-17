<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref } from "vue";
import { RouterView, useRouter } from "vue-router";
import type { MailReference } from "../shared/types";
import AboutDialog from "./components/AboutDialog.vue";
import AppHeader from "./components/AppHeader.vue";
import AppToastHost from "./components/AppToastHost.vue";
import AppearanceDialog from "./components/AppearanceDialog.vue";
import CreateConversationDialog from "./components/CreateConversationDialog.vue";
import McpConsoleDialog from "./components/McpConsoleDialog.vue";
import OverlayScrollThumb from "./components/OverlayScrollThumb.vue";
import QueueDialog from "./components/QueueDialog.vue";
import SearchDialog from "./components/SearchDialog.vue";
import SourcePluginsDialog from "./components/SourcePluginsDialog.vue";
import { useSourcesStore } from "./stores/sources";

export interface CreateConversationDraft {
  sourceId: string;
  cwd?: string;
  prompt?: string;
  references?: MailReference[];
  model?: string;
  effort?: string;
  serviceTier?: string;
}

const sources = useSourcesStore();
const router = useRouter();

const aboutOpen = ref(false);
const searchOpen = ref(false);
const pluginsOpen = ref(false);
const queueOpen = ref(false);
const mcpOpen = ref(false);
const appearanceOpen = ref(false);
const createRefillOpen = ref(false);
const refillDraft = ref<CreateConversationDraft | null>(null);

const MIN_VIEWPORT_WIDTH = 768;
const MIN_VIEWPORT_HEIGHT = 480;
const viewportWidth = ref(typeof window !== "undefined" ? window.innerWidth : 1440);
const viewportHeight = ref(typeof window !== "undefined" ? window.innerHeight : 900);
const isViewportUnsupported = computed(
  () =>
    viewportWidth.value < MIN_VIEWPORT_WIDTH ||
    viewportHeight.value < MIN_VIEWPORT_HEIGHT,
);

function updateViewport() {
  viewportWidth.value = window.innerWidth;
  viewportHeight.value = window.innerHeight;
}

provide("openPluginsDialog", () => {
  pluginsOpen.value = true;
});
provide("openQueueDialog", () => {
  queueOpen.value = true;
});
provide("openCreateWithDraft", (draft: CreateConversationDraft) => {
  queueOpen.value = false;
  refillDraft.value = draft;
  createRefillOpen.value = true;
});

function onRefillCreated(payload: { sourceId: string; conversationId?: string; openAfter: boolean }) {
  createRefillOpen.value = false;
  if (payload.openAfter && payload.conversationId) {
    void router.push({
      path: `/read/${encodeURIComponent(payload.sourceId)}/${encodeURIComponent(payload.conversationId)}`,
      query: { creating: "1" },
    });
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (isViewportUnsupported.value) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    searchOpen.value = !searchOpen.value;
  }
}

onMounted(() => {
  updateViewport();
  void sources.loadStatus();
  window.addEventListener("resize", updateViewport);
  window.addEventListener("keydown", onKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", updateViewport);
  window.removeEventListener("keydown", onKeyDown);
});
</script>

<template>
  <div
    class="viewport-guard"
    :class="{ 'is-visible': isViewportUnsupported }"
    role="status"
    aria-live="polite"
  >
    <div class="md3e-card md3e-card--shape-xl viewport-guard-card">
      <img
        src="/logo.png"
        alt=""
        width="48"
        height="48"
        style="width: 48px; height: 48px; border-radius: 12px; display: block; flex-shrink: 0"
        aria-hidden="true"
      />
      <h1 class="viewport-guard-title">仅支持桌面与平板视口</h1>
      <p class="viewport-guard-desc">
        会话漫游机面向桌面与平板端设计，当前窗口尺寸过小。请拉宽或最大化窗口后继续浏览。
      </p>
      <div style="display: flex; justify-content: center; gap: 8px; flex-wrap: wrap">
        <span class="md3e-badge md3e-badge--tone-neutral md3e-badge--mono md3e-badge--shape-soft">
          当前 {{ viewportWidth }} × {{ viewportHeight }} px
        </span>
        <span class="md3e-badge md3e-badge--tone-neutral md3e-badge--mono md3e-badge--shape-soft">
          要求 ≥ 768 × 480 px
        </span>
      </div>
    </div>
  </div>

  <div v-show="!isViewportUnsupported" class="app-shell">
    <AppHeader
      :on-open-about="() => (aboutOpen = true)"
      :on-open-search="() => (searchOpen = true)"
      :on-open-plugins="() => (pluginsOpen = true)"
      :on-open-queue="() => (queueOpen = true)"
      :on-open-mcp="() => (mcpOpen = true)"
      :on-open-appearance="() => (appearanceOpen = true)"
    />

    <main class="app-main">
      <div class="app-container page-main">
        <RouterView v-slot="{ Component, route }">
          <Transition name="md3e-page" appear>
            <KeepAlive include="SourceOverviewPage">
              <component
                :is="Component"
                :key="
                  route.name === 'home' || route.name === 'source-overview'
                    ? 'source-overview'
                    : route.path
                "
              />
            </KeepAlive>
          </Transition>
        </RouterView>
      </div>
    </main>

    <OverlayScrollThumb />
    <AppToastHost />

    <AboutDialog :open="aboutOpen" @close="aboutOpen = false" />
    <SearchDialog :open="searchOpen" @close="searchOpen = false" />
    <SourcePluginsDialog :open="pluginsOpen" @close="pluginsOpen = false" />
    <QueueDialog :open="queueOpen" @close="queueOpen = false" />
    <McpConsoleDialog :open="mcpOpen" @close="mcpOpen = false" />
    <AppearanceDialog
      :open="appearanceOpen"
      @close="appearanceOpen = false"
    />
    <CreateConversationDialog
      :open="createRefillOpen"
      :initial-source-id="refillDraft?.sourceId || ''"
      :initial-cwd="refillDraft?.cwd || ''"
      :initial-references="refillDraft?.references || []"
      :initial-prompt="refillDraft?.prompt || ''"
      :initial-model="refillDraft?.model || ''"
      :initial-effort="refillDraft?.effort || ''"
      :initial-service-tier="refillDraft?.serviceTier || ''"
      @close="createRefillOpen = false"
      @created="onRefillCreated"
    />
  </div>
</template>
