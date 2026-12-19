<script setup lang="ts">
import { ref } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

withDefaults(
  defineProps<{
    accept?: string;
    multiple?: boolean;
    disabled?: boolean;
  }>(),
  {
    accept: undefined,
    multiple: false,
    disabled: false,
  },
);

const emit = defineEmits<{
  change: [files: FileList | null, event: Event];
}>();

const inputRef = ref<HTMLInputElement | null>(null);
const uiAttrs = useUiComponent("file-trigger");

function onChange(event: Event) {
  const input = event.target as HTMLInputElement;
  emit("change", input.files, event);
}

function open() {
  if (inputRef.value) {
    inputRef.value.value = "";
    inputRef.value.click();
  }
}

defineExpose({ inputEl: inputRef, open });
</script>

<template>
  <span v-bind="uiAttrs" data-ui-slot="root" style="display: contents">
    <input
      ref="inputRef"
      data-ui-slot="control"
      type="file"
      :accept="accept"
      :multiple="multiple"
      :disabled="disabled"
      hidden
      @change="onChange"
    />
    <slot :open="open" />
  </span>
</template>
