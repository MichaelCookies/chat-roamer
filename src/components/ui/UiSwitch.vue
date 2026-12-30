<script setup lang="ts">
import { computed, useSlots } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    size?: "sm" | "md";
    disabled?: boolean;
    ariaLabel?: string;
    label?: string;
    inputClass?: string;
  }>(),
  {
    size: "md",
    disabled: false,
    ariaLabel: undefined,
    label: undefined,
    inputClass: "",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  change: [value: boolean];
}>();

const slots = useSlots();
const hasLabel = computed(() => Boolean(slots.default || props.label));

const uiAttrs = useUiComponent("switch", () => ({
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
    v-if="hasLabel"
    v-bind="uiAttrs"
    class="ui-switch"
    :class="$attrs.class"
    :style="$attrs.style as any"
    data-ui-slot="root"
  >
    <input
      type="checkbox"
      role="switch"
      data-ui-slot="control"
      class="ui-switch-input"
      :class="[{ 'ui-switch-input--sm': size === 'sm' }, inputClass]"
      :checked="modelValue"
      :disabled="disabled"
      :aria-label="ariaLabel"
      @change="onChange"
    />
    <span data-ui-slot="label"><slot>{{ label }}</slot></span>
  </label>
  <input
    v-else
    v-bind="{ ...uiAttrs, ...$attrs }"
    type="checkbox"
    role="switch"
    data-ui-slot="control"
    class="ui-switch-input"
    :class="[{ 'ui-switch-input--sm': size === 'sm' }, inputClass]"
    :checked="modelValue"
    :disabled="disabled"
    :aria-label="ariaLabel"
    @change="onChange"
  />
</template>
