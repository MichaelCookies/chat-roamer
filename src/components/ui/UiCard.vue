<script setup lang="ts">
import { computed, type Component } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    as?: "div" | "button" | "article" | "section" | Component;
    elevation?: "lowest" | "low" | "base" | "high" | "highest" | "none";
    shape?: "md" | "lg" | "xl";
    interactive?: boolean;
    selectable?: boolean;
    selected?: boolean;
    disabled?: boolean;
  }>(),
  {
    as: "div",
    elevation: "base",
    shape: "xl",
    interactive: false,
    selectable: false,
    selected: false,
    disabled: false,
  },
);

const uiAttrs = useUiComponent("card", () => ({
  elevation: props.elevation,
  shape: props.shape,
}));

const classes = computed(() => {
  if (props.selectable) {
    return [
      "md3e-selectable",
      {
        "is-selected": props.selected,
      },
    ];
  }
  return [
    "md3e-card",
    props.elevation !== "none" ? `md3e-card--elevation-${props.elevation}` : "",
    `md3e-card--shape-${props.shape}`,
    {
      "md3e-card--interactive": props.interactive,
      "md3e-card--selected": props.selected,
    },
  ];
});
</script>

<template>
  <component
    :is="as"
    v-bind="uiAttrs"
    :type="as === 'button' ? 'button' : undefined"
    :disabled="as === 'button' ? disabled : undefined"
    :class="classes"
    data-ui-slot="root"
  >
    <slot />
  </component>
</template>
