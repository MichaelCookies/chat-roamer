<script setup lang="ts">
import { computed } from "vue";
import { resolveThemeCapabilityAttrs } from "../../../shared/theme";
import {
  FLUENT_ICON_PATHS,
  MD3_ICON_PATHS,
  ICON_FILL_RULES,
  resolveIconPath,
  type IconChrome,
  type IconName,
} from "../../icons";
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
const ICON_TABLES: Record<IconChrome, Partial<Record<IconName, string>>> = {
  fluent: FLUENT_ICON_PATHS,
  md3: MD3_ICON_PATHS,
};
const iconChrome = computed<IconChrome>(() =>
  resolveThemeCapabilityAttrs(theme.activeTheme.value)["data-icon-set"] as IconChrome,
);
const activeIconSet = computed<IconChrome>(() =>
  ICON_TABLES[iconChrome.value][props.name] ? iconChrome.value : "md3",
);
const pathData = computed(() => resolveIconPath(props.name, iconChrome.value));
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
    :data-icon-set="activeIconSet"
    data-ui-slot="root"
  >
    <path :d="pathData" :fill-rule="fillRule" fill="currentColor" />
  </svg>
</template>
