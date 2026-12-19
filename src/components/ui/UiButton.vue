<script setup lang="ts">
import { computed } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    type?: "button" | "submit" | "reset";
    variant?: "filled" | "tonal" | "outlined" | "text" | "ghost" | "segment" | "fab" | "bare";
    size?: "sm" | "md";
    tone?: "primary" | "neutral" | "danger";
    disabled?: boolean;
    active?: boolean;
    block?: boolean;
  }>(),
  {
    type: "button",
    variant: "filled",
    size: "sm",
    tone: "neutral",
    disabled: false,
    active: false,
    block: false,
  },
);

const uiAttrs = useUiComponent("button", () => ({
  variant: props.variant,
  size: props.size,
  tone: props.tone,
}));

const classes = computed(() => {
  if (props.variant === "bare") return [{ "is-active": props.active }];
  if (props.variant === "fab") return ["reader-floating-fab", { "is-active": props.active }];
  if (props.variant === "segment") {
    return [
      "md3e-connected-item",
      {
        "md3e-connected-item--sm": props.size === "sm",
        "is-active": props.active,
      },
    ];
  }
  if (props.variant === "ghost") {
    return [
      "reader-text-trigger",
      {
        "is-primary": props.tone === "primary",
        "is-danger": props.tone === "danger",
        "is-active": props.active,
      },
    ];
  }
  return [
    "md3e-btn",
    `md3e-btn--${props.variant}`,
    {
      "md3e-btn--sm": props.size === "sm",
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
    :style="block ? { width: '100%' } : undefined"
    :disabled="disabled"
  >
    <slot />
  </button>
</template>
