<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    variant?: "filter" | "capsule" | "ref" | "stat" | "folder";
    active?: boolean;
    interactive?: boolean;
    removable?: boolean;
    removeLabel?: string;
    disabled?: boolean;
    type?: "button" | "submit" | "reset";
  }>(),
  {
    variant: "filter",
    active: false,
    interactive: true,
    removable: false,
    removeLabel: "移除",
    disabled: false,
    type: "button",
  },
);

const emit = defineEmits<{
  click: [event: MouseEvent];
  remove: [];
}>();

const uiAttrs = useUiComponent("chip", () => ({
  variant: props.variant,
}));
</script>

<template>
  <span
    v-if="variant === 'ref' && removable"
    v-bind="uiAttrs"
    class="ref-chip-pill"
    data-ui-slot="root"
  >
    <button
      :type="type"
      class="ref-chip-main"
      data-ui-slot="label"
      :disabled="disabled"
      @click="emit('click', $event)"
    >
      <slot />
    </button>
    <button
      type="button"
      class="ref-chip-remove"
      data-ui-slot="action"
      :aria-label="removeLabel"
      :title="removeLabel"
      :disabled="disabled"
      @click.stop="emit('remove')"
    >
      <UiIcon name="close" :size="13" />
    </button>
  </span>
  <button
    v-else-if="variant === 'ref' && interactive"
    v-bind="uiAttrs"
    :type="type"
    :disabled="disabled"
    class="ref-chip-pill ref-chip-single"
    data-ui-slot="root"
    @click="emit('click', $event)"
  >
    <slot />
  </button>
  <span
    v-else-if="variant === 'ref'"
    v-bind="uiAttrs"
    class="ref-chip-pill ref-chip-single"
    data-ui-slot="root"
  >
    <slot />
  </span>
  <button
    v-else-if="interactive"
    v-bind="uiAttrs"
    :type="type"
    :disabled="disabled"
    :class="[
      variant === 'filter'
        ? 'md3e-chip'
        : variant === 'folder'
          ? 'reader-folder-path'
          : variant === 'stat'
            ? 'header-soft-pill'
            : 'header-path-capsule',
      { 'is-active': active },
    ]"
    data-ui-slot="root"
    @click="emit('click', $event)"
  >
    <slot />
  </button>
  <span
    v-else
    v-bind="uiAttrs"
    :class="[
      variant === 'filter'
        ? 'md3e-chip'
        : variant === 'folder'
          ? 'reader-folder-path'
          : variant === 'stat'
            ? 'header-soft-pill'
            : 'header-path-capsule',
      { 'is-active': active },
    ]"
    data-ui-slot="root"
  >
    <slot />
  </span>
</template>
