import { FLUENT_ICON_PATHS } from "./fluent";
import { MD3_ICON_PATHS, type IconName } from "./md3";

export { FLUENT_ICON_PATHS } from "./fluent";
export { MD3_ICON_PATHS, type IconName } from "./md3";

export type IconChrome = "md3" | "fluent";

/** 默认导出 MD3 图标表以保持兼容 */
export const ICON_PATHS = MD3_ICON_PATHS;

export const ICON_FILL_RULES: Partial<Record<IconName, "evenodd">> = {};

/**
 * 按当前主题控件体系（MD3E vs Fluent 2 / WinUI 3）分发对应图标集，
 * 两个图标表独立维护，互不混用。
 */
export function resolveIconPath(name: IconName, chrome: IconChrome = "md3"): string {
  if (chrome === "fluent") {
    return FLUENT_ICON_PATHS[name] ?? MD3_ICON_PATHS[name];
  }
  return MD3_ICON_PATHS[name];
}
