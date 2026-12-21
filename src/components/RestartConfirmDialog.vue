<script setup lang="ts">
import type { ActiveTaskProbe } from "../../shared/types";
import { UiButton, UiCard, UiDialog } from "./ui";

defineProps<{
  open: boolean;
  actionLabel: string;
  probe: ActiveTaskProbe | null;
}>();

const emit = defineEmits<{
  cancel: [];
  confirm: [];
}>();
</script>

<template>
  <UiDialog variant="confirm" :open="open" title="检测到活跃任务" @close="emit('cancel')">
    <div style="display: grid; gap: 14px">
      <p style="margin: 0; font-size: 13.5px; line-height: 1.55; color: var(--m3-on-surface-variant)">
        {{ actionLabel }}需要重启相关服务才能生效。系统探测到以下活跃任务，直接重启可能导致当前任务中断，是否继续？
      </p>

      <UiCard
        v-if="probe"
        elevation="low"
        shape="md"
        class="restart-probe-card"
      >
        <div
          v-for="item in probe.runningConversations"
          :key="`${item.source}:${item.id}`"
          style="display: flex; align-items: center; gap: 8px"
        >
          <span class="restart-probe-dot" />
          <span>{{ item.source }} 对话「{{ item.title }}」正在生成回复</span>
        </div>
        <div
          v-if="probe.pendingQueueCount > 0"
          style="display: flex; align-items: center; gap: 8px"
        >
          <span class="restart-probe-dot" />
          <span>当前共有 {{ probe.pendingQueueCount }} 条待发送后续任务等待处理</span>
        </div>
        <div
          v-if="probe.incomplete"
          style="display: flex; align-items: center; gap: 8px; color: var(--m3-on-surface-variant)"
        >
          <span class="restart-probe-dot is-muted" />
          <span>部分助手状态未能完成探测，直接重启可能影响正在进行的回复</span>
        </div>
      </UiCard>
    </div>

    <template #actions>
      <UiButton variant="filled" size="md" @click="emit('confirm')">
        仍要重启生效
      </UiButton>
      <UiButton variant="outlined" size="md" @click="emit('cancel')">
        暂不重启
      </UiButton>
    </template>
  </UiDialog>
</template>
