<script setup lang="ts">
import { computed } from "vue";
import { ICON_FILL_RULES, resolveIcon, type IconName } from "../../icons";
import { useTheme } from "../../theme/plugin";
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

const theme = useTheme();
const uiAttrs = useUiComponent("icon");
const icon = computed(() => resolveIcon(props.name, theme.activeTheme.value.capabilities?.iconSet));
const fillRule = computed(() => ICON_FILL_RULES[props.name]);
</script>

<template>
  <svg
    v-bind="uiAttrs"
    class="ui-icon"
    viewBox="0 0 24 24"
    :width="size"
    :height="size"
    :role="label ? 'img' : undefined"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
    :data-icon-set="icon.set"
    data-ui-slot="root"
  >
    <path :d="icon.path" :fill-rule="fillRule" fill="currentColor" />
  </svg>
</template>
