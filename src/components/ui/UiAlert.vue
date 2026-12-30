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
    class="ui-alert"
    :class="`ui-alert--${tone}`"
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
      class="ui-alert-icon"
      data-ui-slot="icon"
    />
    <div class="ui-alert-text" data-ui-slot="text">
      <slot />
    </div>
    <slot name="action" />
    <button
      v-if="closable"
      type="button"
      data-ui-slot="close"
      class="ui-alert-close"
      :aria-label="closeLabel"
      @click="emit('close')"
    >
      <UiIcon name="close" :size="16" />
    </button>
  </div>
</template>
