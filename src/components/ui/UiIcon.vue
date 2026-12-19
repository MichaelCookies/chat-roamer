<script setup lang="ts">
import { computed } from "vue";
import { ICON_FILL_RULES, ICON_PATHS, type IconName } from "../../icons";
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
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

const uiAttrs = useUiComponent("icon");
const pathData = computed(() => ICON_PATHS[props.name]);
const fillRule = computed(() => ICON_FILL_RULES[props.name]);
</script>

<template>
  <svg
    v-bind="uiAttrs"
    class="md3e-icon"
    viewBox="0 0 24 24"
    :width="size"
    :height="size"
    :role="label ? 'img' : undefined"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
    data-ui-slot="root"
  >
    <path :d="pathData" :fill-rule="fillRule" fill="currentColor" />
  </svg>
</template>
