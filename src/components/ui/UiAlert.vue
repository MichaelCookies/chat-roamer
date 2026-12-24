<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    tone?: "info" | "success" | "warning" | "error";
    showIcon?: boolean;
    closable?: boolean;
    closeLabel?: string;
    role?: string;
  }>(),
  {
    tone: "info",
    showIcon: false,
    closable: false,
    closeLabel: "关闭提示",
    role: undefined,
  },
);

const emit = defineEmits<{
  close: [];
}>();

const uiAttrs = useUiComponent("alert", () => ({
  tone: props.tone,
}));
</script>

<template>
  <div
    v-bind="uiAttrs"
    class="md3e-alert"
    :class="`md3e-alert--${tone}`"
    :role="role ?? (tone === 'error' ? 'alert' : 'status')"
    data-ui-slot="root"
  >
    <UiIcon
      v-if="showIcon"
      :name="
        tone === 'info'
          ? 'info'
          : tone === 'success'
            ? 'check-circle-filled'
            : 'alert'
      "
      :size="16"
      class="md3e-alert-icon"
      data-ui-slot="icon"
    />
    <div class="md3e-alert-text" data-ui-slot="text">
      <slot />
    </div>
    <slot name="action" />
    <button
      v-if="closable"
      type="button"
      data-ui-slot="close"
      class="md3e-alert-close"
      :aria-label="closeLabel"
      @click="emit('close')"
    >
      <UiIcon name="close" :size="16" />
    </button>
  </div>
</template>
