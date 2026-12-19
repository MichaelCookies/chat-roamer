<script setup lang="ts">
import type {
  ReleaseNoteItem,
  ResolvedReleaseNotesCard,
} from "../../shared/release-notes";
import { UiButton, UiDialog, UiIcon, UiIconButton } from "./ui";

defineProps<{
  open: boolean;
  card: ResolvedReleaseNotesCard;
}>();

const emit = defineEmits<{
  dismiss: [];
  triggerAction: [item: ReleaseNoteItem];
}>();
</script>

<template>
  <UiDialog
    variant="sheet"
    :open="open"
    aria-labelledby="release-notes-dialog-title"
    @close="emit('dismiss')"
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
          <UiIconButton
            variant="surface"
            size="sm"
            class="release-notes-inline-close"
            :aria-label="card.dismissLabel || '关闭'"
            :title="card.dismissLabel || '关闭'"
            @click="emit('dismiss')"
          >
            <UiIcon name="close" :size="18" />
          </UiIconButton>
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
              <UiButton
                variant="bare"
                class="release-notes-action-btn"
                @click="emit('triggerAction', item)"
              >
                <span>{{ item.actionLabel || "定位查看" }}</span>
                <UiIcon v-if="item.isExternalUrl" name="external-link" :size="14" />
              </UiButton>
            </div>
          </section>
        </div>
      </div>
    </div>

    <UiIconButton
      variant="bare"
      class="release-notes-floating-close"
      :aria-label="card.dismissLabel || '关闭'"
      :title="card.dismissLabel || '关闭'"
      @click="emit('dismiss')"
    >
      <UiIcon name="close" :size="16" />
    </UiIconButton>
  </UiDialog>
</template>
