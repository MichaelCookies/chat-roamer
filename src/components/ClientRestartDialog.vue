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
  declineRestart: [];
}>();

const isFallbackStage = computed(
  () => props.mode === "lock" || props.forceFallback,
);

const dialogTitle = computed(() => {
  if (props.mode === "lock") {
    return `无法更新 ${props.clientLabel} 连接配置`;
  }
  return `强制重启 ${props.clientLabel} 以生效`;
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
        >，当前无法更新。确认后将直接强行结束 {{ clientLabel }} 全部相关进程并重新打开，或你也可以手动退出后重试。
      </template>
      <template v-else>
        由于 {{ clientLabel }} 关闭窗口后仍会驻留后台进程且不会自动重载 MCP 配置，必须直接强行结束其全部相关进程并重新启动才能生效。如有未保存内容或正在生成的回复，请先保存后再继续。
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
          {{ busy ? "正在处理..." : "强制结束并重启" }}
        </UiButton>
        <UiButton
          variant="outlined"
          size="md"
          :disabled="busy"
          @click="emit('declineRestart')"
        >
          不同意，断开并清理配置
        </UiButton>
        <UiButton variant="outlined" size="md" :disabled="busy" @click="emit('cancel')">
          取消
        </UiButton>
      </template>
      <template v-else>
        <UiButton
          v-if="canRestartClient"
          variant="filled"
          tone="danger"
          size="md"
          :disabled="busy"
          @click="emit('confirmRestart', true)"
        >
          {{ busy ? "正在强制重启..." : "强制结束并重启" }}
        </UiButton>
        <UiButton
          variant="outlined"
          size="md"
          :disabled="busy"
          @click="emit('declineRestart')"
        >
          不同意，断开并清理配置
        </UiButton>
      </template>
    </template>
  </UiDialog>
</template>
