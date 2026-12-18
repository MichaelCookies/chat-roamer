<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useTheme } from "../theme/plugin";

const props = defineProps<{
  open: boolean;
  runningTaskCount: number;
}>();

const emit = defineEmits<{
  choose: [payload: { action: "tray" | "quit" | "cancel"; remember: boolean }];
}>();

const theme = useTheme();
const dialogRef = ref<HTMLDialogElement | null>(null);

const rememberChoice = ref(false);
const selectedAction = ref<"tray" | "quit">("tray");

const dialogLayout = computed(
  () => theme.activeTheme.value.craft.dialogLayout ?? "command-bar",
);

watch(
  () => props.open,
  async (nextOpen) => {
    const el = dialogRef.value;
    if (!el) return;
    if (nextOpen) {
      rememberChoice.value = false;
      selectedAction.value = "tray";
      if (!el.open) {
        el.showModal();
      }
      await nextTick();
      el.focus({ preventScroll: true });
    } else if (el.open) {
      el.close();
    }
  },
  { flush: "post", immediate: true },
);

function submit(action: "tray" | "quit" | "cancel") {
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

function onCancel(event: Event) {
  event.preventDefault();
  submit("cancel");
}

function onBackdropClick(event: MouseEvent) {
  if (event.target === dialogRef.value) {
    submit("cancel");
  }
}
</script>

<template>
  <dialog
    ref="dialogRef"
    tabindex="-1"
    style="outline: none"
    class="md3e-dialog md3e-confirm-dialog"
    aria-labelledby="close-prompt-title"
    @cancel="onCancel"
    @click="onBackdropClick"
    @keydown="onDialogKeyDown"
  >
    <div class="md3e-dialog-surface">
      <div class="md3e-confirm-content">
        <h2 id="close-prompt-title" class="md3e-confirm-title">关闭窗口</h2>

        <p v-if="dialogLayout === 'command-bar'" class="md3e-confirm-desc">
          要最小化到系统托盘继续运行，还是直接退出程序？
        </p>

        <div
          v-else
          class="md3e-radio-list"
          role="radiogroup"
          aria-label="关闭窗口时的操作"
        >
          <label class="md3e-radio-row">
            <input
              type="radio"
              name="close-window-action"
              class="md3e-radio-input"
              value="tray"
              :checked="selectedAction === 'tray'"
              @change="selectedAction = 'tray'"
            />
            <span>最小化到系统托盘</span>
          </label>
          <label class="md3e-radio-row">
            <input
              type="radio"
              name="close-window-action"
              class="md3e-radio-input"
              value="quit"
              :checked="selectedAction === 'quit'"
              @change="selectedAction = 'quit'"
            />
            <span>退出程序</span>
          </label>
        </div>

        <div
          v-if="runningTaskCount > 0"
          role="status"
          class="md3e-confirm-task-warn md3e-tabular"
        >
          当前有 {{ runningTaskCount }} 个后台对话任务正在运行，退出程序将中断任务。
        </div>

        <label class="md3e-checkbox" style="margin-top: 2px">
          <input
            type="checkbox"
            class="md3e-checkbox-input"
            :checked="rememberChoice"
            @change="rememberChoice = ($event.target as HTMLInputElement).checked"
          />
          <span>记住本次选择</span>
        </label>
      </div>

      <footer
        v-if="dialogLayout === 'command-bar'"
        class="md3e-confirm-footer--command-bar"
      >
        <button
          type="button"
          class="md3e-btn md3e-btn--filled md3e-confirm-cmd-btn"
          @click="submit('tray')"
        >
          最小化到托盘
        </button>
        <button
          type="button"
          class="md3e-btn md3e-btn--outlined md3e-confirm-cmd-btn"
          @click="submit('quit')"
        >
          退出程序
        </button>
        <button
          type="button"
          class="md3e-btn md3e-btn--outlined md3e-confirm-cmd-btn"
          @click="submit('cancel')"
        >
          取消
        </button>
      </footer>

      <footer v-else class="md3e-confirm-footer--choice">
        <button
          type="button"
          class="md3e-btn md3e-btn--text"
          @click="submit('cancel')"
        >
          取消
        </button>
        <button
          type="button"
          class="md3e-btn md3e-btn--text"
          @click="submit(selectedAction)"
        >
          确定
        </button>
      </footer>
    </div>
  </dialog>
</template>
