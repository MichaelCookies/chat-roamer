import {
  DEFAULT_THEME_ICON_SET,
  THEME_ICON_SET_FLUENT,
  THEME_ICON_SET_MD3,
  type ThemeIconSetId,
} from "../../shared/theme-contract";
import { FLUENT_ICON_PATHS } from "./fluent";
import { MD3_ICON_PATHS, type IconName } from "./md3";

export { FLUENT_ICON_PATHS } from "./fluent";
export { MD3_ICON_PATHS, type IconName } from "./md3";

// 基础表在类型上必须覆盖所有语义名。扩展图集可以只实现部分图标。
const icons: Record<ThemeIconSetId, Partial<Record<IconName, string>>> = {
  [THEME_ICON_SET_FLUENT]: FLUENT_ICON_PATHS,
  [THEME_ICON_SET_MD3]: MD3_ICON_PATHS,
};
export const ICON_PATHS = MD3_ICON_PATHS;
export const ICON_FILL_RULES: Partial<Record<IconName, "evenodd">> = {};

export function resolveIcon(name: IconName, requested: ThemeIconSetId = DEFAULT_THEME_ICON_SET) {
  const path = icons[requested][name];
  return path ? { set: requested, path } : { set: THEME_ICON_SET_MD3, path: ICON_PATHS[name] };
}

export function resolveIconPath(name: IconName, iconSet?: ThemeIconSetId): string {
  return resolveIcon(name, iconSet).path;
}
