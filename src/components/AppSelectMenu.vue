<script setup lang="ts">
import UiSelect, { type SelectMenuOption } from "./ui/UiSelect.vue";

export type { SelectMenuOption };

withDefaults(
  defineProps<{
    modelValue: string;
    options: SelectMenuOption[];
    label: string;
    variant?: "pill" | "plain" | "field";
    align?: "left" | "right";
    disabled?: boolean;
  }>(),
  {
    variant: "pill",
    align: "left",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();
</script>

<template>
  <UiSelect
    :model-value="modelValue"
    :options="options"
    :label="label"
    :variant="variant"
    :align="align"
    :disabled="disabled"
    @update:model-value="emit('update:modelValue', $event)"
  />
</template>
