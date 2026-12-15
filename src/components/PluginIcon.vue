<script lang="ts">
import DOMPurify from "dompurify";
import { computed, reactive, watch } from "vue";

const svgCache = reactive<Record<string, string>>({});
const inflight = new Map<string, Promise<void>>();

function ensurePluginSvg(pluginId: string, force = false): void {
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
import AppIcon from "./AppIcon.vue";

const props = withDefaults(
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

watch(
  () => props.pluginId,
  (id) => {
    if (id) ensurePluginSvg(id);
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
  return id ? svgCache[id] ?? "" : "";
});
</script>

<template>
  <span
    v-if="svgHtml"
    class="md3e-plugin-icon"
    :style="{ width: sizePx, height: sizePx }"
    :role="label ? 'img' : undefined"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
    v-html="svgHtml"
  />
  <AppIcon v-else name="puzzle" :size="size" :label="label" />
</template>
