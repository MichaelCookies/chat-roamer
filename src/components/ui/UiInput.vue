<script setup lang="ts">
import { computed, ref, useAttrs, useSlots } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue?: string | number;
    type?: "text" | "number" | "url" | "email" | "password" | "search";
    variant?: "default" | "pill" | "bare";
    size?: "sm" | "md";
    wrapperClass?: string;
    inputClass?: string;
    disabled?: boolean;
  }>(),
  {
    modelValue: "",
    type: "text",
    variant: "default",
    size: "md",
    wrapperClass: "",
    inputClass: "",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const attrs = useAttrs();
const slots = useSlots();
const inputRef = ref<HTMLInputElement | null>(null);

const uiAttrs = useUiComponent("input", () => ({
  variant: props.variant,
  size: props.size,
}));

const hasFrame = computed(() => Boolean(slots.prefix || slots.suffix || props.wrapperClass));

const inputClasses = computed(() => [
  props.variant === "bare"
    ? ""
    : ["md3e-input", { "md3e-input--pill": props.variant === "pill" }],
  props.inputClass,
]);

const forwardedAttrs = computed(() => {
  if (!hasFrame.value) return attrs;
  const rest: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(attrs)) {
    if (key === "class" || key === "style") continue;
    rest[key] = val;
  }
  return rest;
});

function onInput(event: Event) {
  emit("update:modelValue", (event.target as HTMLInputElement).value);
}

function focus(options?: FocusOptions) {
  inputRef.value?.focus(options);
}

function select() {
  inputRef.value?.select();
}

defineExpose({ inputEl: inputRef, focus, select });
</script>

<template>
  <div
    v-if="hasFrame"
    v-bind="uiAttrs"
    :class="[wrapperClass, attrs.class]"
    :style="attrs.style as any"
    data-ui-slot="frame"
  >
    <slot name="prefix" />
    <input
      ref="inputRef"
      v-bind="forwardedAttrs"
      data-ui-slot="control"
      :type="type"
      :value="modelValue"
      :disabled="disabled"
      :class="inputClasses"
      @input="onInput"
    />
    <slot name="suffix" />
  </div>
  <input
    v-else
    ref="inputRef"
    v-bind="{ ...uiAttrs, ...attrs }"
    data-ui-slot="control"
    :type="type"
    :value="modelValue"
    :disabled="disabled"
    :class="[inputClasses, attrs.class]"
    @input="onInput"
  />
</template>
