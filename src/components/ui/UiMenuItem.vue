<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    selected?: boolean;
    active?: boolean;
    checked?: boolean;
    disabled?: boolean;
    role?: string;
    showCheck?: boolean;
    type?: "button" | "submit" | "reset";
    variant?: "standard" | "bare";
    tone?: "default" | "danger";
  }>(),
  {
    selected: false,
    active: false,
    checked: undefined,
    disabled: false,
    role: "menuitem",
    showCheck: false,
    type: "button",
    variant: "standard",
    tone: "default",
  },
);

const isHighlighted = () => props.selected || props.active;
const isCheckboxItem = () => props.role === "menuitemcheckbox" && props.checked !== undefined;
const uiAttrs = useUiComponent("menu-item", () => ({
  state: isHighlighted() ? "selected" : "idle",
  variant: props.variant,
  tone: props.tone,
}));
</script>

<template>
  <button
    v-bind="uiAttrs"
    :type="type"
    :class="[
      variant === 'bare' ? '' : 'md3e-menu-item',
      {
        'is-selected': selected,
        'is-active': active,
        'is-danger': tone === 'danger',
        'is-unchecked': isCheckboxItem() && !checked,
      },
    ]"
    :role="role"
    :aria-selected="role === 'option' ? isHighlighted() : undefined"
    :aria-checked="
      role === 'menuitemradio' || role === 'menuitemcheckbox'
        ? (checked !== undefined ? checked : isHighlighted())
        : undefined
    "
    :disabled="disabled"
    data-ui-slot="root"
  >
    <slot />
    <span
      v-if="isCheckboxItem()"
      class="md3e-menu-item-checkbox-mark"
      aria-hidden="true"
    >
      <UiIcon v-if="checked" name="check" :size="15" />
    </span>
    <span
      v-else-if="showCheck && isHighlighted()"
      class="md3e-menu-item-check"
      data-ui-slot="check"
      aria-hidden="true"
    >
      <UiIcon name="check" :size="15" />
    </span>
  </button>
</template>
