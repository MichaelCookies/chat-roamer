<script lang="ts">
import DOMPurify from "dompurify";
import { reactive } from "vue";

const svgCache = reactive<Record<string, string>>({});
const inflight = new Map<string, Promise<void>>();

export function ensurePluginSvg(pluginId: string, force = false): void {
  const id = pluginId.trim();
  if (!id || (!force && (svgCache[id] !== undefined || inflight.has(id)))) return;
  const task = fetch(`/api/plugins/${encodeURIComponent(id)}/icon.svg`, {
    headers: { Accept: "image/svg+xml" },
    cache: "no-store",
  })
    .then(async (res) => {
      if (!res.ok) return;
      const raw = await res.text();
      const sanitized = DOMPurify.sanitize(raw, {
        USE_PROFILES: { svg: true, svgFilters: false },
        ADD_TAGS: ["svg", "g", "path", "rect", "circle", "ellipse", "line", "polygon", "polyline"],
        FORBID_TAGS: ["script", "foreignObject", "image", "style", "a"],
      }).trim();
      if (sanitized.startsWith("<svg")) {
        svgCache[id] = sanitized;
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (inflight.get(id) === task) {
        inflight.delete(id);
      }
    });
  inflight.set(id, task);
}

export function refreshPluginIcon(pluginId: string): void {
  ensurePluginSvg(pluginId, true);
}

export function clearPluginIcon(pluginId: string): void {
  const id = pluginId.trim();
  if (!id) return;
  delete svgCache[id];
  inflight.delete(id);
}
</script>

<script setup lang="ts">
import { computed, watch } from "vue";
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

const svgHtml = computed(() => {
  const id = props.pluginId.trim();
  return props.kind === "plugin" && id ? svgCache[id] ?? "" : "";
});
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
