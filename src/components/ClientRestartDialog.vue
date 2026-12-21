<script setup lang="ts">
import { computed } from "vue";
import type { ActiveTaskProbe } from "../../shared/types";
import { UiAlert, UiButton, UiDialog } from "./ui";

const props = withDefaults(
  defineProps<{
    open: boolean;
    clientLabel: string;
    mode: "lock" | "reload";
    busy?: boolean;
    lockedFile?: string;
    canRestartClient?: boolean;
    feedbackError?: string;
    forceFallback?: boolean;
    activeProbe?: ActiveTaskProbe | null;
  }>(),
  {
    busy: false,
    lockedFile: "",
    canRestartClient: false,
    feedbackError: "",
    forceFallback: false,
    activeProbe: null,
  },
);

const emit = defineEmits<{
  cancel: [];
  retryManual: [];
  confirmRestart: [forceAfterTimeout: boolean];
}>();

const isFallbackStage = computed(
  () => props.mode === "lock" || props.forceFallback,
);

const dialogTitle = computed(() => {
  if (props.mode === "lock") {
    return `无法更新 ${props.clientLabel} 连接配置`;
  }
  if (props.forceFallback) {
    return `${props.clientLabel} 暂时无法自动关闭`;
  }
  return `重启 ${props.clientLabel} 以完成更新`;
});

const lockedFileName = computed(() => {
  const raw = props.lockedFile.trim();
  if (!raw) return "";
  const parts = raw.split(/[\\/]/);
  return parts[parts.length - 1] || raw;
});

const hasRunningWarning = computed(() =>
  Boolean(
    props.activeProbe &&
      (props.activeProbe.runningConversations.length > 0 ||
        props.activeProbe.pendingQueueCount > 0),
  ),
);
</script>

<template>
  <UiDialog
    variant="confirm"
    :open="open"
    :title="dialogTitle"
    @close="emit('cancel')"
  >
    <p
      style="
        margin: 0;
        font-size: 14px;
        line-height: 1.5;
        color: var(--m3-on-surface-variant);
      "
    >
      <template v-if="mode === 'lock'">
        {{ clientLabel }} 正在运行并占用配置文件<template v-if="lockedFileName">
          （{{ lockedFileName }}）</template
        >，当前无法更新。建议先手动退出 {{ clientLabel }} 后重试，也可以直接强制关闭并重启。
      </template>
      <template v-else-if="forceFallback">
        {{ clientLabel }} 仍在运行（可能有未保存的内容或后台任务），未能自动关闭。建议先手动退出后重试，也可以强制关闭并重启。
      </template>
      <template v-else>
        将先关闭正在运行的 {{ clientLabel }}，再自动重新打开。如果里面有未保存的内容或正在生成的对话，请先处理后再继续。
      </template>
    </p>

    <UiAlert v-if="hasRunningWarning && activeProbe && !isFallbackStage" tone="info">
      <div style="display: grid; gap: 4px; font-size: 12.5px">
        <div v-for="item in activeProbe.runningConversations" :key="`${item.source}:${item.id}`">
          「{{ item.title }}」正在生成回复，立即重启会中断本轮输出。
        </div>
        <div v-if="activeProbe.pendingQueueCount > 0">
          还有 {{ activeProbe.pendingQueueCount }} 条待发任务在队列中。
        </div>
      </div>
    </UiAlert>

    <UiAlert v-if="feedbackError && !isFallbackStage" tone="error">
      {{ feedbackError }}
    </UiAlert>

    <template #actions>
      <template v-if="isFallbackStage">
        <UiButton
          v-if="canRestartClient"
          variant="filled"
          tone="danger"
          size="md"
          :disabled="busy"
          @click="emit('confirmRestart', true)"
        >
          {{ busy ? "正在处理..." : "强制关闭并重启" }}
        </UiButton>
        <UiButton
          variant="outlined"
          size="md"
          :disabled="busy"
          @click="emit('retryManual')"
        >
          手动关闭后重试
        </UiButton>
        <UiButton variant="outlined" size="md" :disabled="busy" @click="emit('cancel')">
          取消
        </UiButton>
      </template>
      <template v-else>
        <UiButton
          v-if="canRestartClient"
          variant="filled"
          size="md"
          :disabled="busy"
          @click="emit('confirmRestart', false)"
        >
          {{ busy ? "正在重启..." : "关闭并重启" }}
        </UiButton>
        <UiButton variant="outlined" size="md" :disabled="busy" @click="emit('cancel')">
          稍后自己重启
        </UiButton>
      </template>
    </template>
  </UiDialog>
</template>
