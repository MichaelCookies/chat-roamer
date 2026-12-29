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
  if (props.variant === "fab") return ["ui-btn--fab", { "is-active": props.active }];
  if (props.variant === "segment") {
    return [
      "ui-segmented-item",
      {
        "ui-segmented-item--sm": props.size === "sm",
        "is-active": props.active,
      },
    ];
  }
  if (props.variant === "ghost") {
    return [
      "ui-text-trigger",
      {
        "is-primary": props.tone === "primary",
        "is-danger": props.tone === "danger",
        "is-active": props.active,
      },
    ];
  }
  return [
    "ui-btn",
    `ui-btn--${props.variant}`,
    {
      "ui-btn--sm": props.size === "sm",
      "ui-btn--tone-neutral": props.tone === "neutral",
      "ui-btn--tone-error": props.tone === "danger",
      "is-active": props.active,
    },
  ];
});
</script>

<template>
  <button
    v-bind="uiAttrs"
    data-ui-slot="root"
    :type="type"
    :class="classes"
    :style="block ? { width: '100%' } : undefined"
    :disabled="disabled"
  >
    <slot />
  </button>
</template>
