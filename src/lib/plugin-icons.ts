import DOMPurify from "dompurify";
import { reactive } from "vue";

const svgCache = reactive<Record<string, string>>({});
const inflight = new Map<string, Promise<void>>();

export function getCachedPluginSvg(pluginId: string): string {
  const id = pluginId.trim();
  return id ? svgCache[id] ?? "" : "";
}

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
