<script lang="ts">
export { clearPluginIcon, refreshPluginIcon } from "./ui/UiAvatar.vue";
</script>

<script setup lang="ts">
import UiAvatar from "./ui/UiAvatar.vue";

withDefaults(
  defineProps<{
    pluginId?: string;
    size?: number | string;
    label?: string;
  }>(),
  {
    pluginId: "",
    size: 18,
    label: undefined,
  },
);
</script>

<template>
  <UiAvatar kind="plugin" :plugin-id="pluginId" :size="size" :label="label" />
</template>
