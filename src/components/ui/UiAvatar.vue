<script lang="ts">
export { clearPluginIcon, ensurePluginSvg, refreshPluginIcon } from "../../lib/plugin-icons";
</script>

<script setup lang="ts">
import { computed, watch } from "vue";
import { ensurePluginSvg, getCachedPluginSvg } from "../../lib/plugin-icons";
import { useUiComponent } from "../../theme/useThemeComponent";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    kind?: "plugin" | "role" | "brand";
    pluginId?: string;
    size?: number | string;
    label?: string;
  }>(),
  {
    kind: "plugin",
    pluginId: "",
    size: 18,
    label: undefined,
  },
);

const uiAttrs = useUiComponent("avatar", () => ({
  kind: props.kind,
}));

watch(
  () => [props.kind, props.pluginId] as const,
  ([kind, id]) => {
    if (kind === "plugin" && id) ensurePluginSvg(id);
  },
  { immediate: true },
);

const sizePx = computed(() =>
  typeof props.size === "number" || /^\d+$/.test(String(props.size))
    ? `${props.size}px`
    : String(props.size),
);

const svgHtml = computed(() =>
  props.kind === "plugin" ? getCachedPluginSvg(props.pluginId) : "",
);
</script>

<template>
  <span
    v-if="kind === 'plugin' && svgHtml"
    v-bind="uiAttrs"
    class="md3e-plugin-icon"
    :style="{ width: sizePx, height: sizePx }"
    :role="label ? 'img' : undefined"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
    data-ui-slot="root"
    v-html="svgHtml"
  />
  <UiIcon
    v-else-if="kind === 'plugin'"
    v-bind="uiAttrs"
    name="puzzle"
    :size="size"
    :label="label"
  />
  <span v-else v-bind="uiAttrs" data-ui-slot="root">
    <slot />
  </span>
</template>
