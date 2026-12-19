<script setup lang="ts">
import UiSpinner from "./ui/UiSpinner.vue";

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
  <UiSpinner :inline="inline" :label="label" />
</template>
