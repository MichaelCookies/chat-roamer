<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    variant?: "rail" | "outline" | "icon";
    active?: boolean;
    disabled?: boolean;
    type?: "button" | "submit" | "reset";
  }>(),
  {
    variant: "rail",
    active: false,
    disabled: false,
    type: "button",
  },
);

const uiAttrs = useUiComponent("nav-item", () => ({
  variant: props.variant,
}));
</script>

<template>
  <button
    v-bind="uiAttrs"
    :type="type"
    :class="[
      variant === 'outline' ? 'reader-toc-link' : variant === 'icon' ? '' : 'overview-rail-item',
      { 'is-active': active },
    ]"
    :disabled="disabled"
    data-ui-slot="root"
  >
    <slot />
  </button>
</template>
