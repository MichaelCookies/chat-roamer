<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    selected?: boolean;
    active?: boolean;
    disabled?: boolean;
    role?: string;
    showCheck?: boolean;
    type?: "button" | "submit" | "reset";
    variant?: "standard" | "bare";
  }>(),
  {
    selected: false,
    active: false,
    disabled: false,
    role: "menuitem",
    showCheck: false,
    type: "button",
    variant: "standard",
  },
);

const isHighlighted = () => props.selected || props.active;
const uiAttrs = useUiComponent("menu-item", () => ({
  state: isHighlighted() ? "selected" : "idle",
  variant: props.variant,
}));
</script>

<template>
  <button
    v-bind="uiAttrs"
    :type="type"
    :class="[variant === 'bare' ? '' : 'md3e-menu-item', { 'is-selected': selected, 'is-active': active }]"
    :role="role"
    :aria-selected="role === 'option' ? isHighlighted() : undefined"
    :aria-checked="role === 'menuitemradio' || role === 'menuitemcheckbox' ? isHighlighted() : undefined"
    :disabled="disabled"
    data-ui-slot="root"
  >
    <slot />
    <span
      v-if="showCheck && isHighlighted()"
      class="md3e-menu-item-check"
      data-ui-slot="check"
      aria-hidden="true"
    >
      <UiIcon name="check" :size="15" />
    </span>
  </button>
</template>
