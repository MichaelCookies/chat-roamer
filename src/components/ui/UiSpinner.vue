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
    v-if="inline"
    v-bind="uiAttrs"
    class="md3e-inline-spinner"
    data-ui-slot="root"
    aria-hidden="true"
  >
    <svg class="fluent-progress-ring-svg is-inline" viewBox="0 0 32 32" aria-hidden="true" data-ui-slot="ring">
      <circle class="fluent-progress-ring-arc" cx="16" cy="16" r="13" pathLength="100" />
    </svg>
  </span>
  <div
    v-else
    v-bind="uiAttrs"
    class="md3e-spinner"
    role="status"
    :aria-label="label || undefined"
    data-ui-slot="root"
  >
    <svg class="fluent-progress-ring-svg" viewBox="0 0 32 32" aria-hidden="true" data-ui-slot="ring">
      <circle class="fluent-progress-ring-arc" cx="16" cy="16" r="13" pathLength="100" />
    </svg>
  </div>
</template>
