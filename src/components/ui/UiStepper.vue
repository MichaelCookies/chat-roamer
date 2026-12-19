<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    modelValue: number;
    min?: number;
    max?: number;
    step?: number;
    size?: "sm" | "md";
    suffix?: string;
    label?: string;
    decLabel?: string;
    incLabel?: string;
    disabled?: boolean;
  }>(),
  {
    min: 0,
    max: 99,
    step: 1,
    size: "md",
    suffix: "",
    label: "数值调整",
    decLabel: "减少",
    incLabel: "增加",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: number];
}>();

const uiAttrs = useUiComponent("stepper", () => ({
  size: props.size,
}));

function stepBy(delta: number) {
  if (props.disabled) return;
  const next = Math.min(props.max, Math.max(props.min, props.modelValue + delta));
  if (next !== props.modelValue) {
    emit("update:modelValue", next);
  }
}
</script>

<template>
  <div
    v-bind="uiAttrs"
    class="md3e-stepper"
    role="group"
    :aria-label="label"
    data-ui-slot="root"
  >
    <button
      type="button"
      data-ui-slot="dec"
      class="md3e-stepper-btn"
      :disabled="disabled || modelValue <= min"
      :aria-label="decLabel"
      @click="stepBy(-step)"
    >
      −
    </button>
    <span data-ui-slot="value" class="md3e-stepper-val md3e-tabular">
      <slot>{{ modelValue }}{{ suffix ? ` ${suffix}` : "" }}</slot>
    </span>
    <button
      type="button"
      data-ui-slot="inc"
      class="md3e-stepper-btn"
      :disabled="disabled || modelValue >= max"
      :aria-label="incLabel"
      @click="stepBy(step)"
    >
      +
    </button>
  </div>
</template>
