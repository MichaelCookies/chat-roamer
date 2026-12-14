<script setup lang="ts">
import type { ActiveTaskProbe } from "../../shared/types";
import AppDialog from "./AppDialog.vue";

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
  <AppDialog :open="open" title="检测到活跃任务" @close="emit('cancel')">
    <div style="display: grid; gap: 14px">
      <p style="margin: 0; font-size: 13.5px; line-height: 1.55; color: var(--m3-on-surface-variant)">
        {{ actionLabel }}需要重启相关服务才能生效。系统探测到以下活跃任务，直接重启可能导致当前任务中断，是否继续？
      </p>

      <div
        v-if="probe"
        style="padding: 12px 14px; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: grid; gap: 8px; font-size: 13px"
      >
        <div
          v-for="item in probe.runningConversations"
          :key="`${item.source}:${item.id}`"
          style="display: flex; align-items: center; gap: 8px"
        >
          <span style="width: 6px; height: 6px; border-radius: 50%; background-color: var(--m3-primary); flex-shrink: 0" />
          <span>{{ item.source }} 对话「{{ item.title }}」正在生成回复</span>
        </div>
        <div
          v-if="probe.pendingQueueCount > 0"
          style="display: flex; align-items: center; gap: 8px"
        >
          <span style="width: 6px; height: 6px; border-radius: 50%; background-color: var(--m3-primary); flex-shrink: 0" />
          <span>当前共有 {{ probe.pendingQueueCount }} 条待发送后续任务等待处理</span>
        </div>
        <div
          v-if="probe.incomplete"
          style="display: flex; align-items: center; gap: 8px; color: var(--m3-on-surface-variant)"
        >
          <span style="width: 6px; height: 6px; border-radius: 50%; background-color: var(--m3-outline); flex-shrink: 0" />
          <span>部分助手状态未能完成探测，直接重启可能影响正在进行的回复</span>
        </div>
      </div>
    </div>

    <template #actions>
      <button type="button" class="md3e-btn md3e-btn--outlined md3e-btn--sm" @click="emit('cancel')">
        暂不重启
      </button>
      <button type="button" class="md3e-btn md3e-btn--filled md3e-btn--sm" @click="emit('confirm')">
        仍要重启生效
      </button>
    </template>
  </AppDialog>
</template>
