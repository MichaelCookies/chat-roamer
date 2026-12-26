<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { ConversationDetail } from "../../../shared/types";
import type { PinnedReferenceTarget } from "../../composables/useWorkbenchLayout";
import { fetchSourceDetail } from "../../lib/api";
import { useSourcesStore } from "../../stores/sources";
import ConversationMessage from "../ConversationMessage.vue";
import { UiAlert, UiAvatar, UiButton, UiEmptyState, UiIcon, UiIconButton } from "../ui";

const props = defineProps<{
  target: PinnedReferenceTarget;
}>();

const emit = defineEmits<{
  close: [];
}>();

const router = useRouter();
const sources = useSourcesStore();
const detail = ref<ConversationDetail | null>(null);
const loading = ref(false);
const error = ref("");
let reqSeq = 0;

const sourceName = computed(
  () => sources.getPlugin(props.target.sourceId)?.name || props.target.sourceId,
);

watch(
  () => [props.target.sourceId, props.target.conversationId] as const,
  async ([sid, cid]) => {
    const seq = ++reqSeq;
    loading.value = true;
    error.value = "";
    detail.value = null;
    try {
      const res = await fetchSourceDetail(sid, cid);
      if (seq !== reqSeq) return;
      detail.value = res;
    } catch (err) {
      if (seq !== reqSeq) return;
      error.value = err instanceof Error ? err.message : "读取对照会话失败";
    } finally {
      if (seq === reqSeq) loading.value = false;
    }
  },
  { immediate: true },
);

function jumpToPinned() {
  void router.push(`/read/${props.target.sourceId}/${props.target.conversationId}`);
}
</script>

<template>
  <aside aria-label="右侧引用对照副窗" class="reader-ref-split-pane">
    <header class="reader-ref-split-head">
      <div class="reader-ref-split-title-wrap">
        <UiAvatar kind="plugin" :plugin-id="target.sourceId" :size="18" />
        <span class="reader-ref-split-source">{{ sourceName }}</span>
        <span class="reader-ref-split-title">{{ detail?.title || target.title || "对照会话" }}</span>
      </div>

      <div class="reader-ref-split-actions">
        <UiButton variant="ghost" tone="primary" size="sm" @click="jumpToPinned">
          <span>切为主视图</span>
        </UiButton>
        <UiIconButton
          variant="ghost"
          size="sm"
          title="关闭对照分屏"
          aria-label="关闭对照分屏"
          @click="emit('close')"
        >
          <UiIcon name="close" :size="16" />
        </UiIconButton>
      </div>
    </header>

    <div class="reader-ref-split-body">
      <UiEmptyState v-if="loading" variant="loading" text="正在加载对照会话…" />
      <UiAlert v-else-if="error" tone="error">{{ error }}</UiAlert>
      <div v-else-if="detail" class="reader-ref-split-messages">
        <ConversationMessage
          v-for="msg in detail.messages.slice(-16)"
          :key="msg.id"
          :source-id="detail.source"
          :message="msg"
          :force-thought-expanded="false"
          :force-tools-expanded="false"
        />
      </div>
    </div>
  </aside>
</template>
