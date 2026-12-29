<script setup lang="ts">
import type { ReaderExcerpt } from "../composables/useReaderSelection";
import { UiChip } from "./ui";

defineProps<{ excerpt: ReaderExcerpt; disabled: boolean }>();
const emit = defineEmits<{ preview: []; remove: [] }>();
</script>

<template>
  <UiChip
    variant="ref" removable remove-label="移除选段" :disabled="disabled"
    @click="emit('preview')" @remove="emit('remove')"
  >
    <span class="ui-tabular">第 {{ excerpt.turn }} 轮{{ excerpt.role === 'user' ? '提问' : '回复' }}「{{ excerpt.text }}」</span>
  </UiChip>
</template>
