<script setup lang="ts">
import { ref, watch } from "vue";
import AppIcon from "./AppIcon.vue";
import OverlayScrollThumb from "./OverlayScrollThumb.vue";

const props = defineProps<{
  open: boolean;
  title: string;
  lockBodyScroll?: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);

watch(
  () => props.open,
  (nextOpen) => {
    const el = dialogRef.value;
    if (!el) return;
    if (nextOpen && !el.open) {
      el.showModal();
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
    class="md3e-dialog"
    :aria-label="title"
    @cancel="onCancel"
    @click="onBackdropClick"
  >
    <div class="md3e-dialog-surface">
      <header class="md3e-dialog-header">
        <h2 class="md3e-dialog-title">{{ title }}</h2>
        <button
          type="button"
          class="md3e-btn md3e-btn--icon md3e-btn--sm md3e-dialog-close"
          aria-label="关闭弹窗"
          @click="emit('close')"
        >
          <AppIcon name="close" :size="20" />
        </button>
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
