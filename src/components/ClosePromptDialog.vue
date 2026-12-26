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
import { useTheme } from "../theme/plugin";
import { UiButton, UiCard, UiCheckbox, UiDialog, UiIcon, UiRadioGroup } from "./ui";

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

const theme = useTheme();
const sources = useSourcesStore();
const dialogCompRef = ref<InstanceType<typeof UiDialog> | null>(null);
const rememberChoice = ref(false);
const selectedAction = ref<"tray" | "quit">("tray");

const dialogLayout = computed(
  () => theme.activeTheme.value.craft.dialogLayout ?? "command-bar",
);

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

const closeActionOptions = computed(() => [
  { value: "tray" as const, label: "最小化到系统托盘" },
  {
    value: "quit" as const,
    label: normalizedRunningCount.value > 0 ? "中断任务并退出程序" : "退出程序",
  },
]);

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
      selectedAction.value = "tray";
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

function onDialogKeyDown(event: KeyboardEvent) {
  if (event.key !== "Enter") return;
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === "BUTTON" || target.getAttribute("type") === "checkbox")) {
    return;
  }
  event.preventDefault();
  if (isActiveTaskMode.value) {
    emit("cancelActiveTask");
    return;
  }
  submitCloseWindow(dialogLayout.value === "command-bar" ? "tray" : selectedAction.value);
}
</script>

<template>
  <UiDialog
    ref="dialogCompRef"
    variant="confirm"
    :open="open"
    :title="dialogTitle"
    @close="handleCancel"
    @keydown="onDialogKeyDown"
  >
    <p
      v-if="isActiveTaskMode || dialogLayout === 'command-bar' || normalizedRunningCount > 0"
      class="active-task-confirm-desc md3e-tabular"
    >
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
        class="active-task-summary-more md3e-tabular"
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

    <UiRadioGroup
      v-if="!isActiveTaskMode && dialogLayout !== 'command-bar'"
      v-model="selectedAction"
      name="close-window-action"
      label="关闭窗口时的操作"
      :options="closeActionOptions"
    />

    <UiCheckbox
      v-if="!isActiveTaskMode"
      v-model="rememberChoice"
      class="close-prompt-remember"
    >
      记住本次选择
    </UiCheckbox>

    <template #actions>
      <template v-if="isActiveTaskMode">
        <template v-if="dialogLayout === 'command-bar'">
          <UiButton
            variant="outlined"
            tone="danger"
            size="md"
            @click="handleActiveConfirm"
          >
            {{ activeTaskCopy.confirmLabel }}
          </UiButton>
          <UiButton variant="filled" size="md" @click="handleCancel">
            {{ activeTaskCopy.cancelLabel }}
          </UiButton>
        </template>
        <template v-else>
          <UiButton
            variant="text"
            tone="danger"
            size="md"
            @click="handleActiveConfirm"
          >
            {{ activeTaskCopy.confirmLabel }}
          </UiButton>
          <UiButton variant="filled" size="md" @click="handleCancel">
            {{ activeTaskCopy.cancelLabel }}
          </UiButton>
        </template>
      </template>

      <template v-else-if="dialogLayout === 'command-bar'">
        <UiButton
          variant="filled"
          size="md"
          @click="submitCloseWindow('tray')"
        >
          最小化到托盘
        </UiButton>
        <UiButton
          variant="outlined"
          :tone="normalizedRunningCount > 0 ? 'danger' : 'neutral'"
          size="md"
          @click="submitCloseWindow('quit')"
        >
          {{ normalizedRunningCount > 0 ? "中断并退出" : "退出程序" }}
        </UiButton>
        <UiButton
          variant="outlined"
          size="md"
          @click="submitCloseWindow('cancel')"
        >
          取消
        </UiButton>
      </template>

      <template v-else>
        <UiButton
          variant="text"
          tone="neutral"
          size="md"
          @click="submitCloseWindow('cancel')"
        >
          取消
        </UiButton>
        <UiButton
          variant="filled"
          :tone="selectedAction === 'quit' && normalizedRunningCount > 0 ? 'danger' : 'primary'"
          size="md"
          @click="submitCloseWindow(selectedAction)"
        >
          确定
        </UiButton>
      </template>
    </template>
  </UiDialog>
</template>
