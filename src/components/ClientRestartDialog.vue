<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ActiveTaskProbe } from "../../shared/types";
import { UiAlert, UiButton, UiCheckbox, UiDialog } from "./ui";

const props = withDefaults(
  defineProps<{
    open: boolean;
    clientLabel: string;
    mode: "lock" | "reload";
    busy?: boolean;
    lockedFile?: string;
    runningProcessNames?: string[];
    canRestartClient?: boolean;
    feedbackError?: string;
    suggestForce?: boolean;
    activeProbe?: ActiveTaskProbe | null;
  }>(),
  {
    busy: false,
    lockedFile: "",
    runningProcessNames: () => [],
    canRestartClient: false,
    feedbackError: "",
    suggestForce: false,
    activeProbe: null,
  },
);

const emit = defineEmits<{
  cancel: [];
  retryManual: [];
  confirmRestart: [forceAfterTimeout: boolean];
}>();

const forceAfterTimeout = ref(false);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      forceAfterTimeout.value = false;
    }
  },
);

const dialogTitle = computed(() =>
  props.mode === "lock"
    ? `配置文件被占用，需要重启 ${props.clientLabel}`
    : `退出并重启 ${props.clientLabel} 以加载新版配置`,
);

const lockedFileName = computed(() => {
  const raw = props.lockedFile.trim();
  if (!raw) return "";
  const parts = raw.split(/[\\/]/);
  return parts[parts.length - 1] || raw;
});

const processLabel = computed(() =>
  props.runningProcessNames.length > 0
    ? props.runningProcessNames.join("、")
    : props.clientLabel,
);

const hasRunningWarning = computed(() =>
  Boolean(
    props.activeProbe &&
      (props.activeProbe.runningConversations.length > 0 ||
        props.activeProbe.pendingQueueCount > 0),
  ),
);
</script>

<template>
  <UiDialog :open="open" :title="dialogTitle" @close="emit('cancel')">
    <div style="display: grid; gap: 14px">
      <p
        style="
          margin: 0;
          font-size: 13.5px;
          line-height: 1.6;
          color: var(--m3-on-surface-variant);
        "
      >
        <template v-if="mode === 'lock'">
          检测到 {{ processLabel }} 正在后台运行并占用配置文件<template v-if="lockedFileName">
            「{{ lockedFileName }}」</template
          >，导致当前无法完成写入。
        </template>
        <template v-else>
          最新配置与桥接脚本已准备就绪，但 {{ processLabel }} 仍在使用旧会话。退出后台并重新打开后即可加载新版 MCP 工具。
        </template>
      </p>

      <div
        style="
          padding: 12px 14px;
          border-radius: var(--m3-shape-md);
          background-color: var(--m3-surface-container-low);
          border: 1px solid var(--m3-outline-variant);
          display: grid;
          gap: 10px;
          font-size: 13px;
        "
      >
        <div style="color: var(--m3-on-surface); font-weight: 500">
          授权后将按顺序执行：发送优雅退出信号 → 写入并校验配置 → 重新打开 {{ clientLabel }}
        </div>
        <div style="color: var(--m3-on-surface-variant); line-height: 1.5">
          请先确认 {{ clientLabel }} 中没有未保存的代码修改或正在进行的长任务。
        </div>
        <UiCheckbox
          v-if="canRestartClient"
          v-model="forceAfterTimeout"
          size="sm"
          :disabled="busy"
        >
          <span
            style="font-size: 12.5px"
            :style="{
              color: suggestForce ? 'var(--m3-error)' : 'var(--m3-on-surface)',
              fontWeight: suggestForce ? 600 : 400,
            }"
          >
            若 5 秒内未响应优雅退出，允许强制结束残留后台进程
          </span>
        </UiCheckbox>
      </div>

      <UiAlert v-if="hasRunningWarning && activeProbe" tone="info">
        <div style="display: grid; gap: 4px; font-size: 12.5px">
          <div v-for="item in activeProbe.runningConversations" :key="`${item.source}:${item.id}`">
            检测到「{{ item.title }}」正在生成回复，立即重启会中断该轮输出。
          </div>
          <div v-if="activeProbe.pendingQueueCount > 0">
            当前还有 {{ activeProbe.pendingQueueCount }} 条待发送跨助手任务排队中。
          </div>
        </div>
      </UiAlert>

      <UiAlert v-if="feedbackError" tone="error">
        {{ feedbackError }}
      </UiAlert>
    </div>

    <template #actions>
      <UiButton variant="outlined" size="sm" :disabled="busy" @click="emit('cancel')">
        取消
      </UiButton>
      <UiButton
        v-if="mode === 'lock'"
        variant="outlined"
        size="sm"
        :disabled="busy"
        @click="emit('retryManual')"
      >
        我已手动关闭，直接重试
      </UiButton>
      <UiButton
        v-if="canRestartClient"
        variant="filled"
        size="sm"
        :disabled="busy"
        @click="emit('confirmRestart', forceAfterTimeout)"
      >
        {{ busy ? "正在处理..." : `授权退出并重启 ${clientLabel}` }}
      </UiButton>
    </template>
  </UiDialog>
</template>
