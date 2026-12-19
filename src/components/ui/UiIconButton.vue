<script setup lang="ts">
import { computed } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    type?: "button" | "submit" | "reset";
    variant?: "ghost" | "tonal" | "outlined" | "surface" | "bare";
    size?: "xs" | "sm" | "md";
    tone?: "neutral" | "primary" | "danger";
    disabled?: boolean;
    active?: boolean;
  }>(),
  {
    type: "button",
    variant: "ghost",
    size: "sm",
    tone: "neutral",
    disabled: false,
    active: false,
  },
);

const uiAttrs = useUiComponent("icon-button", () => ({
  variant: props.variant,
  size: props.size,
  tone: props.tone,
}));

const classes = computed(() => {
  if (props.variant === "bare") return [{ "is-active": props.active }];
  if (props.variant === "ghost") {
    return [
      "md3e-icon-trigger",
      {
        "is-primary": props.tone === "primary",
        "is-danger": props.tone === "danger",
        "is-active": props.active,
      },
    ];
  }
  return [
    "md3e-btn",
    "md3e-btn--icon",
    props.variant === "outlined" ? "md3e-btn--outlined" : props.variant === "surface" ? "md3e-btn--text" : "md3e-btn--tonal",
    {
      "md3e-btn--sm": props.size === "sm" || props.size === "xs",
      "md3e-btn--tone-neutral": props.tone === "neutral",
      "md3e-btn--tone-error": props.tone === "danger",
      "is-active": props.active,
    },
  ];
});
</script>

<template>
  <button
    v-bind="uiAttrs"
    :type="type"
    :class="classes"
    :disabled="disabled"
  >
    <slot />
  </button>
</template>
