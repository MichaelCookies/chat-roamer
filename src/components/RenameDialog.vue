<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { UiAlert, UiButton, UiDialog, UiInput } from "./ui";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    description?: string;
    placeholder?: string;
    initialValue: string;
    allowEmpty?: boolean;
    resetLabel?: string;
    saving?: boolean;
    error?: string;
    maxLength?: number;
  }>(),
  {
    description: "",
    placeholder: "",
    allowEmpty: false,
    resetLabel: "",
    saving: false,
    error: "",
    maxLength: 120,
  },
);

const emit = defineEmits<{
  close: [];
  submit: [value: string];
}>();

const draft = ref("");
const inputRef = ref<InstanceType<typeof UiInput> | null>(null);

watch(
  () => props.open,
  async (opened) => {
    if (!opened) return;
    draft.value = props.initialValue;
    await nextTick();
    inputRef.value?.focus();
    inputRef.value?.select();
  },
);

function submitDraft() {
  if (props.saving) return;
  const trimmed = draft.value.trim();
  if (!trimmed && !props.allowEmpty) return;
  emit("submit", trimmed);
}

function submitReset() {
  if (props.saving || !props.allowEmpty) return;
  emit("submit", "");
}
</script>

<template>
  <UiDialog :open="open" :title="title" @close="emit('close')">
    <div style="display: grid; gap: 12px">
      <p v-if="description" style="font-size: 13.5px; color: var(--sys-on-surface-variant)">
        {{ description }}
      </p>
      <UiInput
        ref="inputRef"
        v-model="draft"
        type="text"
        :placeholder="placeholder"
        :maxlength="maxLength"
        :disabled="saving"
        @keydown.enter.prevent="submitDraft"
      />
      <UiAlert v-if="error" tone="error">{{ error }}</UiAlert>
    </div>

    <template #actions>
      <UiButton
        v-if="allowEmpty && resetLabel && initialValue.trim()"
        variant="text"
        tone="neutral"
        size="md"
        :disabled="saving"
        style="margin-inline-end: auto"
        @click="submitReset"
      >
        {{ resetLabel }}
      </UiButton>
      <UiButton variant="text" tone="primary" size="md" :disabled="saving" @click="emit('close')">
        取消
      </UiButton>
      <UiButton
        variant="filled"
        size="md"
        :disabled="saving || (!allowEmpty && !draft.trim())"
        @click="submitDraft"
      >
        {{ saving ? "保存中…" : "保存" }}
      </UiButton>
    </template>
  </UiDialog>
</template>
