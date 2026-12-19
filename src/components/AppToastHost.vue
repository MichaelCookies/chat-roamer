<script setup lang="ts">
import { useAppToasts, type AppToastItem } from "../composables/useAppToasts";
import { UiButton, UiIcon, UiIconButton, UiToast } from "./ui";

const { toasts, dismissToast } = useAppToasts();

function handleAction(toast: AppToastItem) {
  const fn = toast.onAction;
  dismissToast(toast.id);
  fn?.();
}
</script>

<template>
  <div class="app-toast-host" aria-live="polite" aria-label="系统通知">
    <TransitionGroup name="md3e-toast" tag="div" class="app-toast-stack">
      <UiToast
        v-for="toast in toasts"
        :key="toast.id"
        :tone="toast.tone"
      >
        <div class="app-toast-head" data-ui-slot="head">
          <span class="app-toast-title" data-ui-slot="title">{{ toast.title }}</span>
          <UiIconButton
            class="app-toast-close"
            aria-label="关闭通知"
            @click="dismissToast(toast.id)"
          >
            <UiIcon name="close" :size="15" />
          </UiIconButton>
        </div>
        <p v-if="toast.detail" class="app-toast-detail" data-ui-slot="detail">{{ toast.detail }}</p>
        <div v-if="toast.actionLabel && toast.onAction" class="app-toast-actions" data-ui-slot="actions">
          <UiButton
            variant="ghost"
            tone="primary"
            style="font-size: 13px"
            @click="handleAction(toast)"
          >
            {{ toast.actionLabel }}
          </UiButton>
        </div>
      </UiToast>
    </TransitionGroup>
  </div>
</template>
