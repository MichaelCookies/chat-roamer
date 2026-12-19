<script setup lang="ts">
import UiDialog from "./ui/UiDialog.vue";

defineProps<{
  open: boolean;
  title: string;
  lockBodyScroll?: boolean;
  overflowVisible?: boolean;
  dialogClass?: string;
}>();

const emit = defineEmits<{
  close: [];
}>();
</script>

<template>
  <UiDialog
    :open="open"
    :title="title"
    :lock-body-scroll="lockBodyScroll"
    :overflow-visible="overflowVisible"
    :dialog-class="dialogClass"
    @close="emit('close')"
  >
    <template v-if="$slots.title" #title>
      <slot name="title" />
    </template>
    <template v-if="$slots.headerActions" #headerActions>
      <slot name="headerActions" />
    </template>
    <slot />
    <template v-if="$slots.actions" #actions>
      <slot name="actions" />
    </template>
  </UiDialog>
</template>
