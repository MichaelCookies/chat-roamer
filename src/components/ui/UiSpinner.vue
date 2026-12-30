<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    inline?: boolean;
    label?: string;
  }>(),
  {
    inline: false,
    label: "",
  },
);

const uiAttrs = useUiComponent("spinner", () => ({
  size: props.inline ? "inline" : "default",
}));
</script>

<template>
  <span
    v-bind="uiAttrs"
    :class="inline ? 'ui-inline-spinner' : 'ui-spinner'"
    data-ui-slot="root"
    :role="inline ? undefined : 'status'"
    :aria-hidden="inline ? true : undefined"
    :aria-label="inline ? undefined : label || undefined"
  >
    <svg class="ui-progress-ring-svg" viewBox="0 0 32 32" aria-hidden="true">
      <circle class="ui-progress-ring-arc" cx="16" cy="16" r="13" pathLength="100" data-ui-slot="ring" />
      <path class="ui-loading-shape" data-ui-slot="shape" d="M16 2 Q30 2 30 16 Q30 30 16 30 Q2 30 2 16 Q2 2 16 2Z" />
    </svg>
  </span>
</template>
