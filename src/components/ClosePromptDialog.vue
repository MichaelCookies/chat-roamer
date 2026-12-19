<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useTheme } from "../theme/plugin";
import { UiButton, UiCheckbox, UiDialog, UiRadioGroup } from "./ui";

const props = defineProps<{
  open: boolean;
  runningTaskCount: number;
}>();

const emit = defineEmits<{
  choose: [payload: { action: "tray" | "quit" | "cancel"; remember: boolean }];
}>();

const theme = useTheme();
const dialogCompRef = ref<InstanceType<typeof UiDialog> | null>(null);
const rememberChoice = ref(false);
const selectedAction = ref<"tray" | "quit">("tray");

const dialogLayout = computed(
  () => theme.activeTheme.value.craft.dialogLayout ?? "command-bar",
);

const closeActionOptions = [
  { value: "tray" as const, label: "最小化到系统托盘" },
  { value: "quit" as const, label: "退出程序" },
];

watch(
  () => props.open,
  (nextOpen) => {
    if (nextOpen) {
      rememberChoice.value = false;
      selectedAction.value = "tray";
    }
  },
  { immediate: true },
);

function submit(action: "tray" | "quit" | "cancel") {
  if (action === "tray" || action === "quit") {
    dialogCompRef.value?.closeImmediately();
  }
  emit("choose", {
    action,
    remember: action === "cancel" ? false : rememberChoice.value,
  });
}

function onDialogKeyDown(event: KeyboardEvent) {
  if (event.key !== "Enter") return;
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === "BUTTON" || target.getAttribute("type") === "checkbox")) {
    return;
  }
  event.preventDefault();
  submit(dialogLayout.value === "command-bar" ? "tray" : selectedAction.value);
}
</script>

<template>
  <UiDialog
    ref="dialogCompRef"
    variant="confirm"
    :open="open"
    aria-labelledby="close-prompt-title"
    @close="submit('cancel')"
    @keydown="onDialogKeyDown"
  >
    <div class="md3e-confirm-content">
      <h2 id="close-prompt-title" class="md3e-confirm-title">关闭窗口</h2>

      <p v-if="dialogLayout === 'command-bar'" class="md3e-confirm-desc">
        要最小化到系统托盘继续运行，还是直接退出程序？
      </p>

      <UiRadioGroup
        v-else
        v-model="selectedAction"
        name="close-window-action"
        label="关闭窗口时的操作"
        :options="closeActionOptions"
      />

      <div
        v-if="runningTaskCount > 0"
        role="status"
        class="md3e-confirm-task-warn md3e-tabular"
      >
        当前有 {{ runningTaskCount }} 个后台对话任务正在运行，退出程序将中断任务。
      </div>

      <UiCheckbox v-model="rememberChoice" style="margin-top: 2px">
        记住本次选择
      </UiCheckbox>
    </div>

    <footer
      v-if="dialogLayout === 'command-bar'"
      class="md3e-confirm-footer--command-bar"
    >
      <UiButton
        variant="filled"
        size="md"
        class="md3e-confirm-cmd-btn"
        @click="submit('tray')"
      >
        最小化到托盘
      </UiButton>
      <UiButton
        variant="outlined"
        size="md"
        class="md3e-confirm-cmd-btn"
        @click="submit('quit')"
      >
        退出程序
      </UiButton>
      <UiButton
        variant="outlined"
        size="md"
        class="md3e-confirm-cmd-btn"
        @click="submit('cancel')"
      >
        取消
      </UiButton>
    </footer>

    <footer v-else class="md3e-confirm-footer--choice">
      <UiButton
        variant="text"
        tone="primary"
        size="md"
        @click="submit('cancel')"
      >
        取消
      </UiButton>
      <UiButton
        variant="text"
        tone="primary"
        size="md"
        @click="submit(selectedAction)"
      >
        确定
      </UiButton>
    </footer>
  </UiDialog>
</template>
