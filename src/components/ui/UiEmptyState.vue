<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";
import UiSpinner from "./UiSpinner.vue";

const props = withDefaults(
  defineProps<{
    variant?: "default" | "compact" | "loading";
    text?: string;
  }>(),
  {
    variant: "default",
    text: "",
  },
);

const uiAttrs = useUiComponent("empty-state", () => ({
  variant: props.variant,
}));
</script>

<template>
  <div
    v-bind="uiAttrs"
    :class="variant === 'loading' ? 'loading-state' : variant === 'compact' ? 'reader-toc-empty' : 'empty-state'"
    :role="variant === 'loading' ? 'status' : undefined"
    data-ui-slot="root"
  >
    <UiSpinner v-if="variant === 'loading'" :label="text || '加载中'" />
    <slot name="icon" />
    <slot>
      <span v-if="text">{{ text }}</span>
    </slot>
    <slot name="actions" />
  </div>
</template>
