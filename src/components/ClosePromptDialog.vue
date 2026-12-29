<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  describeActiveTaskConfirm,
  type ActiveTaskConfirmAction,
} from "../../shared/desktop-close";
import {
  extractMailHeadline,
  resolveMailTargetTitle,
} from "../lib/mail-display";
import { useSourcesStore } from "../stores/sources";
import { UiButton, UiCard, UiCheckbox, UiDialog, UiIcon } from "./ui";

const props = withDefaults(
  defineProps<{
    open: boolean;
    mode?: "close-window" | "active-task";
    action?: ActiveTaskConfirmAction;
    runningTaskCount: number;
  }>(),
  {
    mode: "close-window",
    action: "quit",
  },
);

const emit = defineEmits<{
  choose: [payload: { action: "tray" | "quit" | "cancel"; remember: boolean }];
  confirmActiveTask: [];
  cancelActiveTask: [];
  inspectQueue: [];
}>();

const sources = useSourcesStore();
const dialogCompRef = ref<InstanceType<typeof UiDialog> | null>(null);
const rememberChoice = ref(false);

const renderedMode = ref<"close-window" | "active-task">(props.mode);
const renderedAction = ref<ActiveTaskConfirmAction>(props.action);
const renderedRunningCount = ref<number>(props.runningTaskCount);

watch(
  () => [props.open, props.mode, props.action, props.runningTaskCount] as const,
  ([isOpen, nextMode, nextAction, nextCount]) => {
    if (!isOpen) return;
    renderedMode.value = nextMode;
    renderedAction.value = nextAction;
    renderedRunningCount.value = nextCount;
  },
  { immediate: true },
);

const isActiveTaskMode = computed(() => renderedMode.value === "active-task");
const normalizedRunningCount = computed(() =>
  Math.max(0, Math.floor(Number(renderedRunningCount.value) || 0)),
);
const hasRunningTasks = computed(
  () => isActiveTaskMode.value || normalizedRunningCount.value > 0,
);

const activeTaskCopy = computed(() =>
  describeActiveTaskConfirm(renderedAction.value, Math.max(1, normalizedRunningCount.value)),
);

const dialogTitle = computed(() =>
  isActiveTaskMode.value ? activeTaskCopy.value.title : "关闭窗口",
);

const dialogDesc = computed(() => {
  if (isActiveTaskMode.value) {
    return `${activeTaskCopy.value.description}（仅统计本应用自身托管的后台任务与待命队列，不影响外部独立打开的客户端窗口）`;
  }
  if (normalizedRunningCount.value > 0) {
    return `仍有 ${normalizedRunningCount.value} 个由本应用托管的任务或待命会话正在进行（不影响外部独立窗口）。最小化到托盘可保持继续运行，直接退出会中断当前托管任务。`;
  }
  return "要最小化到系统托盘继续运行，还是直接退出程序？";
});

function onConfirm() {
  if (isActiveTaskMode.value) handleActiveConfirm();
  else submitCloseWindow("tray");
}

interface RunningTaskSummary {
  id: string;
  sourceName: string;
  title: string;
}

const runningSummaries = computed<RunningTaskSummary[]>(() => {
  const items = sources.state.mailboxView?.items ?? [];
  return items
    .filter((item) => item.status === "running")
    .map((item) => {
      const sourceName = sources.getPluginLabel(item.targetSource);
      const headline =
        extractMailHeadline(item.content) ||
        resolveMailTargetTitle(item, (sourceId) => sources.getBucket(sourceId).items) ||
        "正在执行协作任务";
      return {
        id: item.id,
        sourceName,
        title: headline,
      };
    });
});

const visibleTasks = computed(() =>
  hasRunningTasks.value ? runningSummaries.value.slice(0, 2) : [],
);

const extraRunningCount = computed(() => {
  if (visibleTasks.value.length === 0) return 0;
  const knownTotal = Math.max(
    runningSummaries.value.length,
    normalizedRunningCount.value,
  );
  return Math.max(0, knownTotal - visibleTasks.value.length);
});

watch(
  () => [props.open, props.mode],
  ([nextOpen]) => {
    if (nextOpen) {
      rememberChoice.value = false;
    }
  },
  { immediate: true },
);

function submitCloseWindow(action: "tray" | "quit" | "cancel") {
  if (action === "tray" || action === "quit") {
    dialogCompRef.value?.closeImmediately();
  }
  emit("choose", {
    action,
    remember: action === "cancel" ? false : rememberChoice.value,
  });
}

function handleActiveConfirm() {
  dialogCompRef.value?.closeImmediately();
  emit("confirmActiveTask");
}

function handleCancel() {
  if (isActiveTaskMode.value) {
    emit("cancelActiveTask");
    return;
  }
  submitCloseWindow("cancel");
}

function handleInspectQueue() {
  emit("inspectQueue");
}
</script>

<template>
  <UiDialog
    ref="dialogCompRef"
    variant="confirm"
    :open="open"
    :title="dialogTitle"
    :confirm-action="isActiveTaskMode
      ? { label: activeTaskCopy.confirmLabel, danger: true }
      : { label: '最小化到托盘', choiceLabel: '最小化到系统托盘' }"
    :alternative-action="isActiveTaskMode ? undefined : {
      label: hasRunningTasks ? '中断并退出' : '退出程序',
      choiceLabel: hasRunningTasks ? '中断任务并退出程序' : '退出程序',
      danger: hasRunningTasks,
    }"
    :choice-label="isActiveTaskMode ? undefined : '关闭窗口时的操作'"
    :cancel-label="isActiveTaskMode ? activeTaskCopy.cancelLabel : '取消'"
    :prefer-cancel="isActiveTaskMode"
    :enter-action="isActiveTaskMode ? 'cancel' : 'confirm'"
    @confirm="onConfirm"
    @alternative="submitCloseWindow('quit')"
    @close="handleCancel"
  >
    <template #prompt>
      <p v-if="!hasRunningTasks" class="active-task-confirm-desc">{{ dialogDesc }}</p>
    </template>
    <p v-if="hasRunningTasks" class="active-task-confirm-desc ui-tabular">
      {{ dialogDesc }}
    </p>

    <UiCard
      v-if="visibleTasks.length > 0"
      elevation="low"
      shape="md"
      class="active-task-summary-card"
    >
      <div
        v-for="item in visibleTasks"
        :key="item.id"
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
        另有 {{ extraRunningCount }} 个任务正在后台执行
      </div>
    </UiCard>

    <div v-if="hasRunningTasks" class="active-task-queue-row">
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

    <template #afterChoices>
      <UiCheckbox v-if="!isActiveTaskMode" v-model="rememberChoice" class="close-prompt-remember">
        记住本次选择
      </UiCheckbox>
    </template>
  </UiDialog>
</template>
