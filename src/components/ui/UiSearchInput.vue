<script setup lang="ts">
import { ref, useAttrs } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue?: string;
    variant?: "header" | "toolbar" | "dialog" | "outline";
    inputClass?: string;
    placeholder?: string;
    disabled?: boolean;
  }>(),
  {
    modelValue: "",
    variant: "toolbar",
    inputClass: "",
    placeholder: "",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const attrs = useAttrs();
const inputRef = ref<HTMLInputElement | null>(null);

const uiAttrs = useUiComponent("search-input", () => ({
  variant: props.variant,
}));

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
  <input
    ref="inputRef"
    v-bind="{ ...uiAttrs, ...attrs }"
    data-ui-slot="control"
    type="search"
    :value="modelValue"
    :placeholder="placeholder"
    :disabled="disabled"
    class="ui-input ui-search-input"
    :class="[{ 'ui-input--pill': variant !== 'dialog' }, inputClass]"
    @input="onInput"
  />
</template>
