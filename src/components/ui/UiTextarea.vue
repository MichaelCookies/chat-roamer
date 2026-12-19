<script setup lang="ts">
import { ref } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    modelValue?: string;
    variant?: "default" | "bare";
    disabled?: boolean;
  }>(),
  {
    modelValue: "",
    variant: "default",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const textareaRef = ref<HTMLTextAreaElement | null>(null);
const uiAttrs = useUiComponent("textarea", () => ({
  variant: props.variant,
}));

function onInput(event: Event) {
  emit("update:modelValue", (event.target as HTMLTextAreaElement).value);
}

function focus(options?: FocusOptions) {
  textareaRef.value?.focus(options);
}

defineExpose({ textareaEl: textareaRef, focus });
</script>

<template>
  <textarea
    ref="textareaRef"
    v-bind="uiAttrs"
    data-ui-slot="control"
    :class="variant === 'default' ? 'md3e-textarea' : ''"
    :value="modelValue"
    :disabled="disabled"
    @input="onInput"
  />
</template>
