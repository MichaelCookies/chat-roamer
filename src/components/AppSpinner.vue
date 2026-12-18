<script setup lang="ts">
withDefaults(
  defineProps<{
    inline?: boolean;
    label?: string;
  }>(),
  {
    inline: false,
    label: "",
  },
);
</script>

<template>
  <span v-if="inline" class="md3e-inline-spinner" aria-hidden="true">
    <svg class="fluent-progress-ring-svg is-inline" viewBox="0 0 32 32" aria-hidden="true">
      <circle class="fluent-progress-ring-arc" cx="16" cy="16" r="13" pathLength="100" />
    </svg>
  </span>
  <div v-else class="md3e-spinner" role="status" :aria-label="label || undefined">
    <svg class="fluent-progress-ring-svg" viewBox="0 0 32 32" aria-hidden="true">
      <circle class="fluent-progress-ring-arc" cx="16" cy="16" r="13" pathLength="100" />
    </svg>
  </div>
</template>
