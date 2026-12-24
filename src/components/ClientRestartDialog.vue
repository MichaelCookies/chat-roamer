<script setup lang="ts">
import { computed } from "vue";
import type { ActiveTaskProbe } from "../../shared/types";
import { useSourcesStore } from "../stores/sources";
import { useTheme } from "../theme/plugin";
import { UiAlert, UiButton, UiCard, UiDialog } from "./ui";

const props = withDefaults(
  defineProps<{
    open: boolean;
    clientLabel: string;
    mode: "lock" | "reload";
    terminateMode?: "graceful_then_force" | "immediate_force";
    busy?: boolean;
    lockedFile?: string;
    canRestartClient?: boolean;
    feedbackError?: string;
    forceFallback?: boolean;
    activeProbe?: ActiveTaskProbe | null;
  }>(),
  {
    terminateMode: "graceful_then_force",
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

const theme = useTheme();
const sources = useSourcesStore();
const dialogLayout = computed(
  () => theme.activeTheme.value.craft.dialogLayout ?? "command-bar",
);

const isImmediateForce = computed(
  () => props.mode === "lock" || props.terminateMode === "immediate_force",
);

const dialogTitle = computed(() => {
  if (props.mode === "lock") {
    return `无法更新 ${props.clientLabel} 连接配置`;
  }
  return isImmediateForce.value
    ? `强制重启 ${props.clientLabel} 以生效`
    : `重启 ${props.clientLabel} 以生效`;
});

const primaryLabel = computed(() => {
  if (props.busy) return "正在重启…";
  return isImmediateForce.value ? "强制重启" : "重启软件";
});

const primaryTone = computed(() =>
  isImmediateForce.value ? ("danger" as const) : ("primary" as const),
);

const deferLabel = computed(() =>
  props.mode === "lock" ? "取消" : "稍后重启",
);

const lockedFileName = computed(() => {
  const raw = props.lockedFile.trim();
  if (!raw) return "";
  const parts = raw.split(/[\\/]/);
  return parts[parts.length - 1] || raw;
});

const visibleRunning = computed(() =>
  (props.activeProbe?.runningConversations ?? []).slice(0, 2).map((item) => ({
    key: `${item.source}:${item.id}`,
    sourceName: sources.getPluginLabel(item.source),
    title: item.title || "正在生成回复",
  })),
);

const extraRunningCount = computed(() =>
  Math.max(
    0,
    (props.activeProbe?.runningConversations.length ?? 0) - visibleRunning.value.length,
  ),
);

const hasRunningWarning = computed(() =>
  Boolean(
    props.activeProbe &&
      (visibleRunning.value.length > 0 ||
        props.activeProbe.pendingQueueCount > 0 ||
        props.activeProbe.incomplete),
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
    <p class="active-task-confirm-desc">
      <template v-if="mode === 'lock'">
        {{ clientLabel }} 正在运行并占用配置文件<template v-if="lockedFileName">
          （{{ lockedFileName }}）</template
        >，当前无法更新。确认后将直接结束 {{ clientLabel }} 全部相关进程并重新打开；也可暂不处理，或断开并清理配置。
      </template>
      <template v-else-if="isImmediateForce">
        确认后将直接结束 {{ clientLabel }} 后台驻留进程并重新启动；窗口弹出后仍需在后台挂载工具，请等待顶栏提示条显示就绪后再开始对话。如有未保存内容或正在生成的回复，请先保存后再继续。
      </template>
      <template v-else>
        确认后将关闭并重新打开 {{ clientLabel }} 以加载最新连接配置。如有未保存内容或正在生成的回复，请先保存后再继续。
      </template>
    </p>

    <UiCard
      v-if="hasRunningWarning && activeProbe"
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
        class="active-task-summary-more md3e-tabular"
      >
        另有 {{ extraRunningCount }} 个对话正在生成回复
      </div>

      <div
        v-if="activeProbe.pendingQueueCount > 0"
        class="active-task-summary-more md3e-tabular"
      >
        当前共有 {{ activeProbe.pendingQueueCount }} 条待发任务在队列中
      </div>

      <div
        v-if="activeProbe.incomplete"
        class="active-task-summary-more"
      >
        部分助手状态未能完成探测，直接重启可能影响正在进行的回复
      </div>
    </UiCard>

    <UiAlert v-if="feedbackError" tone="error">
      {{ feedbackError }}
    </UiAlert>

    <template #actions>
      <template v-if="dialogLayout === 'command-bar'">
        <UiButton
          v-if="canRestartClient"
          variant="filled"
          :tone="primaryTone"
          size="md"
          :disabled="busy"
          @click="emit('confirmRestart', isImmediateForce)"
        >
          {{ primaryLabel }}
        </UiButton>
        <UiButton
          variant="outlined"
          size="md"
          :disabled="busy"
          @click="emit('declineRestart')"
        >
          断开并清理
        </UiButton>
        <UiButton
          variant="outlined"
          size="md"
          :disabled="busy"
          @click="emit('cancel')"
        >
          {{ deferLabel }}
        </UiButton>
      </template>
      <template v-else>
        <UiButton
          variant="text"
          tone="neutral"
          size="md"
          class="confirm-action-split-start"
          :disabled="busy"
          @click="emit('declineRestart')"
        >
          断开并清理
        </UiButton>
        <UiButton
          variant="text"
          tone="neutral"
          size="md"
          :disabled="busy"
          @click="emit('cancel')"
        >
          {{ deferLabel }}
        </UiButton>
        <UiButton
          v-if="canRestartClient"
          variant="filled"
          :tone="primaryTone"
          size="md"
          :disabled="busy"
          @click="emit('confirmRestart', isImmediateForce)"
        >
          {{ primaryLabel }}
        </UiButton>
      </template>
    </template>
  </UiDialog>
</template>
