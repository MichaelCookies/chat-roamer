<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useTheme } from "../../theme/plugin";
import { useUiComponent } from "../../theme/useThemeComponent";
import OverlayScrollThumb from "../OverlayScrollThumb.vue";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title?: string;
    variant?: "standard" | "confirm" | "sheet";
    lockBodyScroll?: boolean;
    overflowVisible?: boolean;
    dialogClass?: string;
    ariaLabelledby?: string;
    autoFocusCloseSkip?: boolean;
  }>(),
  {
    title: "",
    variant: "standard",
    lockBodyScroll: false,
    overflowVisible: false,
    dialogClass: "",
    ariaLabelledby: undefined,
    autoFocusCloseSkip: true,
  },
);

const emit = defineEmits<{
  close: [];
  keydown: [event: KeyboardEvent];
}>();

const theme = useTheme();
const dialogRef = ref<HTMLDialogElement | null>(null);
const instantClosing = ref(false);
const confirmFooterClass = computed(() =>
  (theme.activeTheme.value.craft.dialogLayout ?? "command-bar") === "command-bar"
    ? "md3e-confirm-footer--command-bar"
    : "md3e-confirm-footer--choice",
);
const uiAttrs = useUiComponent("dialog", () => ({
  variant: props.variant,
}));

function closeImmediately() {
  instantClosing.value = true;
  const el = dialogRef.value;
  if (!el) return;
  el.classList.add("is-instant-close");
  if (el.open) {
    el.close();
  }
}

watch(
  () => props.open,
  async (nextOpen) => {
    const el = dialogRef.value;
    if (!el) return;
    if (nextOpen && !el.open) {
      instantClosing.value = false;
      el.classList.remove("is-instant-close");
      el.showModal();
      await nextTick();
      if (props.variant !== "standard" || !props.autoFocusCloseSkip) {
        el.focus({ preventScroll: true });
      } else if (document.activeElement?.classList.contains("md3e-dialog-close")) {
        el.focus({ preventScroll: true });
      }
    } else if (!nextOpen && el.open) {
      el.close();
    }
  },
  { flush: "post", immediate: true },
);

function onCancel(event: Event) {
  event.preventDefault();
  emit("close");
}

function onBackdropClick(event: MouseEvent) {
  if (event.target === dialogRef.value) {
    emit("close");
  }
}

defineExpose({ dialogEl: dialogRef, closeImmediately });
</script>

<template>
  <dialog
    ref="dialogRef"
    v-bind="uiAttrs"
    tabindex="-1"
    style="outline: none"
    class="md3e-dialog"
    :class="[
      {
        'is-overflow-visible': overflowVisible,
        'is-instant-close': instantClosing,
        'md3e-confirm-dialog': variant === 'confirm',
        'release-notes-dialog': variant === 'sheet',
      },
      dialogClass,
    ]"
    :aria-label="ariaLabelledby ? undefined : title || undefined"
    :aria-labelledby="ariaLabelledby"
    data-ui-slot="root"
    @cancel="onCancel"
    @click="onBackdropClick"
    @keydown="emit('keydown', $event)"
  >
    <template v-if="variant === 'standard'">
      <div class="md3e-dialog-surface" data-ui-slot="surface">
        <header class="md3e-dialog-header" data-ui-slot="header">
          <slot name="title">
            <h2 class="md3e-dialog-title">{{ title }}</h2>
          </slot>
          <div style="display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0">
            <slot name="headerActions" />
            <button
              type="button"
              class="md3e-btn md3e-btn--icon md3e-btn--sm md3e-dialog-close"
              aria-label="关闭弹窗"
              @click="emit('close')"
            >
              <UiIcon name="close" :size="20" />
            </button>
          </div>
        </header>
        <div
          class="md3e-dialog-body"
          :class="{ 'is-scroll-locked': lockBodyScroll }"
          data-ui-slot="body"
        >
          <slot />
        </div>
        <footer v-if="$slots.actions" class="md3e-dialog-actions" data-ui-slot="actions">
          <slot name="actions" />
        </footer>
      </div>
      <OverlayScrollThumb :scope-el="dialogRef" />
    </template>
    <template v-else-if="variant === 'confirm'">
      <div class="md3e-dialog-surface" data-ui-slot="surface">
        <template v-if="$slots.actions">
          <div class="md3e-confirm-content">
            <h2 v-if="title" class="md3e-confirm-title">{{ title }}</h2>
            <slot />
          </div>
          <footer :class="confirmFooterClass">
            <slot name="actions" />
          </footer>
        </template>
        <slot v-else />
      </div>
    </template>
    <template v-else>
      <slot />
      <OverlayScrollThumb :scope-el="dialogRef" />
    </template>
  </dialog>
</template>
