<script setup lang="ts">
import type { IconName } from "../icons";
import UiIcon from "./ui/UiIcon.vue";

withDefaults(
  defineProps<{
    name: IconName;
    size?: number | string;
    label?: string;
  }>(),
  {
    size: 18,
    label: undefined,
  },
);
</script>

<template>
  <UiIcon :name="name" :size="size" :label="label" />
</template>
