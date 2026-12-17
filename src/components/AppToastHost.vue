<script setup lang="ts">
import { useAppToasts, type AppToastItem } from "../composables/useAppToasts";
import AppIcon from "./AppIcon.vue";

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
      <div
        v-for="toast in toasts"
        :key="toast.id"
        class="app-toast-card"
        :class="`is-${toast.tone}`"
        role="status"
      >
        <div class="app-toast-body">
          <div class="app-toast-head">
            <span class="app-toast-title">{{ toast.title }}</span>
            <button
              type="button"
              class="md3e-icon-trigger app-toast-close"
              aria-label="关闭通知"
              @click="dismissToast(toast.id)"
            >
              <AppIcon name="close" :size="15" />
            </button>
          </div>
          <p v-if="toast.detail" class="app-toast-detail">{{ toast.detail }}</p>
          <div v-if="toast.actionLabel && toast.onAction" class="app-toast-actions">
            <button
              type="button"
              class="reader-text-trigger is-primary"
              style="font-size: 13px"
              @click="handleAction(toast)"
            >
              {{ toast.actionLabel }}
            </button>
          </div>
        </div>
      </div>
    </TransitionGroup>
  </div>
</template>
