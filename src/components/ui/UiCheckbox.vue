<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    size?: "sm" | "md";
    variant?: "standard" | "compact-filter";
    disabled?: boolean;
  }>(),
  {
    size: "md",
    variant: "standard",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  change: [value: boolean];
}>();

const uiAttrs = useUiComponent("checkbox", () => ({
  size: props.size,
}));

function onChange(event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  emit("update:modelValue", checked);
  emit("change", checked);
}
</script>

<template>
  <label
    v-if="variant === 'compact-filter'"
    v-bind="uiAttrs"
    class="filter-cli-checkbox"
    :class="{ 'is-checked': modelValue }"
    data-ui-slot="root"
  >
    <input
      type="checkbox"
      data-ui-slot="control"
      class="filter-cli-checkbox-input"
      :checked="modelValue"
      :disabled="disabled"
      @change="onChange"
    />
    <span class="filter-cli-checkbox-box" aria-hidden="true">
      <UiIcon v-if="modelValue" name="check" :size="13" />
    </span>
    <span data-ui-slot="label" style="display: contents">
      <slot />
    </span>
  </label>
  <label
    v-else
    v-bind="uiAttrs"
    class="md3e-checkbox"
    data-ui-slot="root"
  >
    <input
      type="checkbox"
      data-ui-slot="control"
      class="md3e-checkbox-input"
      :checked="modelValue"
      :disabled="disabled"
      @change="onChange"
    />
    <span data-ui-slot="label">
      <slot />
    </span>
  </label>
</template>
