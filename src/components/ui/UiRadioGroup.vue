<script setup lang="ts" generic="T extends string = string">
import { useUiComponent } from "../../theme/useThemeComponent";

export interface RadioGroupOption<V extends string = string> {
  value: V;
  label: string;
  disabled?: boolean;
}

const props = defineProps<{
  modelValue: T;
  name: string;
  options: ReadonlyArray<RadioGroupOption<T>>;
  label?: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: T];
}>();

const uiAttrs = useUiComponent("radio-group");
</script>

<template>
  <div
    v-bind="uiAttrs"
    class="md3e-radio-list"
    role="radiogroup"
    :aria-label="label"
    data-ui-slot="root"
  >
    <label
      v-for="opt in options"
      :key="opt.value"
      class="md3e-radio-row"
      data-ui-slot="row"
    >
      <input
        type="radio"
        data-ui-slot="control"
        class="md3e-radio-input"
        :name="props.name"
        :value="opt.value"
        :checked="modelValue === opt.value"
        :disabled="opt.disabled"
        @change="emit('update:modelValue', opt.value)"
      />
      <span data-ui-slot="label">{{ opt.label }}</span>
    </label>
  </div>
</template>
