<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import type {
  ReleaseNoteItem,
  ResolvedReleaseNotesCard,
} from "../../shared/release-notes";
import AppIcon from "./AppIcon.vue";
import OverlayScrollThumb from "./OverlayScrollThumb.vue";

const props = defineProps<{
  open: boolean;
  card: ResolvedReleaseNotesCard;
}>();

const emit = defineEmits<{
  dismiss: [];
  triggerAction: [item: ReleaseNoteItem];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);

watch(
  () => props.open,
  async (nextOpen) => {
    const el = dialogRef.value;
    if (!el) return;
    if (nextOpen) {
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

function onCancel(event: Event) {
  event.preventDefault();
  emit("dismiss");
}

function onBackdropClick(event: MouseEvent) {
  if (event.target === dialogRef.value) {
    emit("dismiss");
  }
}
</script>

<template>
  <dialog
    ref="dialogRef"
    tabindex="-1"
    style="outline: none"
    class="md3e-dialog release-notes-dialog"
    aria-labelledby="release-notes-dialog-title"
    @cancel="onCancel"
    @click="onBackdropClick"
  >
    <div class="release-notes-surface">
      <div class="release-notes-scroll">
        <header class="release-notes-head">
          <div class="release-notes-head-text">
            <h2 id="release-notes-dialog-title" class="release-notes-title">
              {{ card.dialogTitle }}
            </h2>
            <p v-if="card.subtitle" class="release-notes-subtitle">
              {{ card.subtitle }}
            </p>
          </div>
          <button
            type="button"
            class="md3e-btn md3e-btn--icon md3e-btn--sm release-notes-inline-close"
            :aria-label="card.dismissLabel || '关闭'"
            :title="card.dismissLabel || '关闭'"
            @click="emit('dismiss')"
          >
            <AppIcon name="close" :size="18" />
          </button>
        </header>

        <div class="release-notes-list">
          <section
            v-for="item in card.items"
            :key="item.id"
            class="release-notes-item"
          >
            <div class="release-notes-item-head">
              <h3 class="release-notes-item-title">{{ item.title }}</h3>
              <span v-if="item.badge" class="release-notes-badge">
                <span>{{ item.badge }}</span>
              </span>
            </div>

            <p v-if="item.summary" class="release-notes-item-summary">
              {{ item.summary }}
            </p>

            <div v-if="item.action" class="release-notes-item-action">
              <button
                type="button"
                class="release-notes-action-btn"
                @click="emit('triggerAction', item)"
              >
                <span>{{ item.actionLabel || "定位查看" }}</span>
                <AppIcon v-if="item.isExternalUrl" name="external-link" :size="14" />
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>

    <button
      type="button"
      class="release-notes-floating-close"
      :aria-label="card.dismissLabel || '关闭'"
      :title="card.dismissLabel || '关闭'"
      @click="emit('dismiss')"
    >
      <AppIcon name="close" :size="16" />
    </button>

    <OverlayScrollThumb :scope-el="dialogRef" />
  </dialog>
</template>
