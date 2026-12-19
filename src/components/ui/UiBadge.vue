<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    tone?: "neutral" | "primary" | "secondary" | "tertiary" | "error";
    shape?: "pill" | "soft";
    tabular?: boolean;
  }>(),
  {
    tone: "neutral",
    shape: "soft",
    tabular: false,
  },
);

const uiAttrs = useUiComponent("badge", () => ({
  tone: props.tone,
  shape: props.shape,
}));
</script>

<template>
  <span
    v-bind="uiAttrs"
    class="md3e-badge"
    :class="[
      `md3e-badge--tone-${tone}`,
      {
        'md3e-badge--shape-soft': shape === 'soft',
        'md3e-tabular': tabular,
        'md3e-badge--mono': tabular,
      },
    ]"
    data-ui-slot="root"
  >
    <slot />
  </span>
</template>
