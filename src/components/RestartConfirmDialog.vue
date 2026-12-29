<script setup lang="ts">
import { computed, inject } from "vue";
import type { ActiveTaskProbe } from "../../shared/types";
import { useSourcesStore } from "../stores/sources";
import { UiButton, UiCard, UiDialog, UiIcon } from "./ui";

const props = defineProps<{
  open: boolean;
  actionLabel: string;
  probe: ActiveTaskProbe | null;
}>();

const emit = defineEmits<{
  cancel: [];
  confirm: [];
}>();

const sources = useSourcesStore();
const openQueueDialog = inject<() => void>("openQueueDialog", () => {});

const visibleRunning = computed(() =>
  (props.probe?.runningConversations ?? []).slice(0, 2).map((item) => ({
    key: `${item.source}:${item.id}`,
    sourceName: sources.getPluginLabel(item.source),
    title: item.title || "正在生成回复",
  })),
);

const extraRunningCount = computed(() =>
  Math.max(0, (props.probe?.runningConversations.length ?? 0) - visibleRunning.value.length),
);

const hasSummaryCard = computed(() =>
  Boolean(
    props.probe &&
      (visibleRunning.value.length > 0 ||
        props.probe.pendingQueueCount > 0 ||
        props.probe.incomplete),
  ),
);

const showQueueLink = computed(() =>
  Boolean(
    props.probe &&
      (props.probe.runningConversations.length > 0 || props.probe.pendingQueueCount > 0),
  ),
);

function handleInspectQueue() {
  openQueueDialog();
}
</script>

<template>
  <UiDialog
    variant="confirm"
    :open="open"
    title="仍有活跃任务正在执行"
    :confirm-action="{ label: '中断并重启', danger: true }"
    prefer-cancel
    cancel-label="暂不重启"
    @confirm="emit('confirm')"
    @close="emit('cancel')"
  >
    <p class="active-task-confirm-desc">
      {{ actionLabel }}需要重启相关服务才能生效，立即重启会中断正在运行的助手任务。
    </p>

    <UiCard
      v-if="hasSummaryCard && probe"
      elevation="low"
      shape="md"
      class="active-task-summary-card"
    >
      <div
        v-for="item in visibleRunning"
        :key="item.key"
        class="active-task-summary-row"
      >
        <div class="active-task-summary-main">
          <span class="active-task-summary-source">{{ item.sourceName }}</span>
          <span class="active-task-summary-title">{{ item.title }}</span>
        </div>
        <span class="active-task-summary-status">执行中</span>
      </div>

      <div
        v-if="extraRunningCount > 0"
        class="active-task-summary-more ui-tabular"
      >
        另有 {{ extraRunningCount }} 个对话正在生成回复
      </div>

      <div
        v-if="probe.pendingQueueCount > 0"
        class="active-task-summary-more ui-tabular"
      >
        当前共有 {{ probe.pendingQueueCount }} 条待发任务在队列中
      </div>

      <div
        v-if="probe.incomplete"
        class="active-task-summary-more"
      >
        部分助手状态未能完成探测，直接重启可能影响正在进行的回复
      </div>
    </UiCard>

    <div v-if="showQueueLink" class="active-task-queue-row">
      <UiButton
        variant="ghost"
        tone="primary"
        size="sm"
        @click="handleInspectQueue"
      >
        查看任务队列
        <UiIcon name="chevron-right" :size="14" />
      </UiButton>
    </div>
  </UiDialog>
</template>
