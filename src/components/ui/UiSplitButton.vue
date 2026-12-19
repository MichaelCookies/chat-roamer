<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    variant?: "filled" | "tonal";
    size?: "sm" | "md";
    disabled?: boolean;
    leadingDisabled?: boolean;
    trailingDisabled?: boolean;
    expanded?: boolean;
    leadingLabel?: string;
    trailingLabel?: string;
    trailingTitle?: string;
  }>(),
  {
    variant: "filled",
    size: "sm",
    disabled: false,
    leadingDisabled: false,
    trailingDisabled: false,
    expanded: false,
    leadingLabel: undefined,
    trailingLabel: "更多选项",
    trailingTitle: undefined,
  },
);

const emit = defineEmits<{
  leadingClick: [event: MouseEvent];
  trailingClick: [event: MouseEvent];
}>();

const uiAttrs = useUiComponent("split-button", () => ({
  variant: props.variant,
}));
</script>

<template>
  <div v-bind="uiAttrs" class="md3e-split-wrap" data-ui-slot="root">
    <button
      type="button"
      data-ui-slot="leading"
      class="md3e-btn md3e-split-leading"
      :class="[`md3e-btn--${variant}`, { 'md3e-btn--sm': size === 'sm' }]"
      :disabled="disabled || leadingDisabled"
      :aria-label="leadingLabel"
      @click="emit('leadingClick', $event)"
    >
      <slot />
    </button>
    <button
      type="button"
      data-ui-slot="trailing"
      class="md3e-btn md3e-split-trailing"
      :class="[`md3e-btn--${variant}`, { 'md3e-btn--sm': size === 'sm' }]"
      :disabled="disabled || trailingDisabled"
      :aria-label="trailingLabel"
      :title="trailingTitle || trailingLabel"
      :aria-expanded="expanded"
      aria-haspopup="menu"
      @click="emit('trailingClick', $event)"
    >
      <UiIcon name="chevron-down" :size="16" class="md3e-split-chevron" data-ui-slot="chevron" />
    </button>
  </div>
</template>
