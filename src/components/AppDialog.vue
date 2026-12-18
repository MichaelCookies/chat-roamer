<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import AppIcon from "./AppIcon.vue";
import OverlayScrollThumb from "./OverlayScrollThumb.vue";

const props = defineProps<{
  open: boolean;
  title: string;
  lockBodyScroll?: boolean;
  overflowVisible?: boolean;
  dialogClass?: string;
}>();

const emit = defineEmits<{
  close: [];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);

watch(
  () => props.open,
  async (nextOpen) => {
    const el = dialogRef.value;
    if (!el) return;
    if (nextOpen && !el.open) {
      el.showModal();
      await nextTick();
      if (document.activeElement?.classList.contains("md3e-dialog-close")) {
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
</script>

<template>
  <dialog
    ref="dialogRef"
    tabindex="-1"
    style="outline: none"
    class="md3e-dialog"
    :class="[{ 'is-overflow-visible': overflowVisible }, dialogClass]"
    :aria-label="title"
    @cancel="onCancel"
    @click="onBackdropClick"
  >
    <div class="md3e-dialog-surface">
      <header class="md3e-dialog-header">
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
            <AppIcon name="close" :size="20" />
          </button>
        </div>
      </header>
      <div class="md3e-dialog-body" :class="{ 'is-scroll-locked': lockBodyScroll }">
        <slot />
      </div>
      <footer v-if="$slots.actions" class="md3e-dialog-actions">
        <slot name="actions" />
      </footer>
    </div>
    <OverlayScrollThumb :scope-el="dialogRef" />
  </dialog>
</template>
