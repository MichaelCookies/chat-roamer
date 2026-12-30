import { assertAllowedKeys, assertPlainObject } from "./theme-fields";
import {
  SYSTEM_COLOR_KEYS,
  THEME_ICON_SET_IDS,
  type ThemeIconSetId,
  type UiContractModeVarKey,
  type UiContractSharedVarKey,
} from "./theme-contract";

// 只为已经迁移的组件开放输入。输出契约的其余变量不是主题包的写入权限。
type SharedKey = Exclude<UiContractSharedVarKey,
  "--ui-menu-check-display" | "--ui-rail-width" | "--ui-rail-item-radius" | "--ui-rail-indicator-display">;
type ModeKey = UiContractModeVarKey;
export interface ThemeUi {
  shared: Partial<Record<SharedKey, string>>;
  light: Partial<Record<ModeKey, string>>;
  dark: Partial<Record<ModeKey, string>>;
}
export const LIGHT_TARGETS = ["rail", "dock", "action"] as const;
export type LightTarget = typeof LIGHT_TARGETS[number];

export interface ThemeCapabilities {
  iconSet?: ThemeIconSetId;
  menuIndicator?: "bar" | "check";
  loadingIndicator?: "ring" | "morph";
  pointLight?: boolean;
  pointLightTargets?: readonly LightTarget[];
  cardHover?: "overlay" | "surface";
}
export interface ThemePresentation {
  ui?: ThemeUi;
  capabilities?: ThemeCapabilities;
}

// 缺省值就是产品的基础外观。目录为空时也能构造；不接受包名、材质或风格枚举作为输入。
const sharedDefaults: Record<SharedKey, string> = {
  "--ui-turn-bubble-radius": "14px",
  "--ui-turn-bubble-tail-radius": "var(--sys-shape-xs)",
  "--ui-rail-radius": "0px",
  "--ui-rail-gap": "0px",
  "--ui-rail-backdrop": "none",
  "--ui-rail-indicator-width": "3px",
  "--ui-dock-bar-radius": "var(--sys-flyout-radius)",
  "--ui-dock-bar-end-radius": "0px",
  "--ui-dock-bar-gap": "0px",
  "--ui-dock-bar-backdrop": "blur(var(--sys-backdrop-blur)) saturate(165%)",
  "--ui-action-backdrop": "none",
  "--ui-action-back-size": "34px",
  "--ui-light-size": "84px",
  "--ui-light-rim-size": "120px",
  "--ui-light-hover-opacity": "0.36",
  "--ui-light-press-opacity": "1",
  "--ui-select-trigger-height": "var(--ui-btn-sm-min-height)",
  "--ui-select-trigger-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 9%, transparent)",
  "--ui-dialog-radius": "var(--sys-flyout-radius)",
  "--ui-dialog-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 10%, transparent)",
  "--ui-dialog-title-size": "18px",
  "--ui-dialog-backdrop-bg": "color-mix(in srgb, var(--sys-scrim) 36%, transparent)",
  "--ui-dialog-backdrop-filter": "none",
  "--ui-dialog-actions-padding": "14px 24px",
  "--ui-dialog-actions-border-top": "1px solid color-mix(in srgb, var(--sys-on-surface) 7%, transparent)",
  "--ui-dialog-actions-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 55%, transparent)",
  "--ui-confirm-width": "412px",
  "--ui-confirm-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 11%, transparent)",
  "--ui-confirm-content-padding": "24px",
  "--ui-confirm-gap": "12px",
  "--ui-confirm-title-size": "20px",
  "--ui-confirm-title-weight": "600",
  "--ui-confirm-actions-padding": "20px 24px",
  "--ui-confirm-actions-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 8%, transparent)",
  "--ui-flyout-padding": "5px",
  "--ui-flyout-backdrop": "blur(var(--sys-backdrop-blur)) saturate(165%)",
  "--ui-flyout-split-inner-radius": "var(--sys-flyout-radius)",
  "--ui-menu-item-min-height": "34px",
  "--ui-menu-item-padding": "6px 12px",
  "--ui-menu-item-radius": "var(--sys-control-radius)",
  "--ui-menu-item-selected-bg": "color-mix(in srgb, var(--sys-on-surface) 5.5%, transparent)",
  "--ui-menu-item-selected-weight": "600",
  "--ui-confirm-radius": "var(--ui-dialog-radius)",
  "--ui-btn-min-height": "32px",
  "--ui-btn-sm-min-height": "30px",
  "--ui-dock-btn-height": "34px",
  "--ui-btn-sm-padding-x": "12px",
  "--ui-btn-radius": "var(--sys-control-radius)",
  // 仅编译器生成这条单向继承；包不能传入任意组件间的 var() 引用。
  "--ui-btn-toolbar-radius": "var(--ui-btn-radius)",
  "--ui-btn-fab-radius": "var(--sys-control-radius)",
  "--ui-btn-fab-active-radius": "var(--sys-control-radius)",
  "--ui-btn-weight": "500",
  "--ui-btn-filled-border": "1px solid color-mix(in srgb, var(--sys-scrim) 8%, var(--sys-primary))",
  "--ui-btn-filled-border-bottom": "color-mix(in srgb, var(--sys-scrim) 22%, var(--sys-primary))",
  "--ui-btn-filled-weight": "600",
  "--ui-btn-tonal-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 82%, transparent)",
  "--ui-btn-tonal-color": "var(--sys-on-surface)",
  "--ui-btn-tonal-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 9%, transparent)",
  "--ui-btn-tonal-border-bottom": "color-mix(in srgb, var(--sys-on-surface) 16%, transparent)",
  "--ui-btn-outlined-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 82%, transparent)",
  "--ui-btn-outlined-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 9%, transparent)",
  "--ui-btn-outlined-border-bottom": "color-mix(in srgb, var(--sys-on-surface) 16%, transparent)",
  "--ui-card-radius-md": "var(--sys-shape-md)",
  "--ui-card-radius-lg": "var(--sys-flyout-radius)",
  "--ui-card-radius-xl": "var(--sys-flyout-radius)",
  "--ui-card-hover-overlay-opacity": "0",
  "--ui-card-selected-bg": "color-mix(in srgb, var(--sys-primary) 8%, var(--sys-surface-container-lowest))",
  "--ui-card-selected-color": "var(--sys-on-surface)",
  "--ui-card-selected-border": "var(--sys-card-selected-border)",
  "--ui-card-selected-shadow": "inset 0 0 0 1px var(--sys-card-selected-border)",
  "--ui-selectable-radius": "var(--sys-shape-md)",
  "--ui-selectable-border-color": "color-mix(in srgb, var(--sys-on-surface) 8%, transparent)",
  "--ui-selectable-hover-border-color": "color-mix(in srgb, var(--sys-on-surface) 14%, transparent)",
  "--ui-selectable-selected-border-color": "var(--sys-card-selected-border)",
  "--ui-selectable-selected-shadow": "inset 0 0 0 1px var(--sys-card-selected-border)",
  "--ui-segmented-padding": "3px",
  "--ui-segmented-radius": "var(--sys-shape-md)",
  "--ui-segmented-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 7%, transparent)",
  "--ui-segmented-bg": "color-mix(in srgb, var(--sys-on-surface) 5%, transparent)",
  "--ui-segmented-item-radius": "var(--sys-control-radius)",
  "--ui-segmented-item-sm-radius": "var(--sys-control-radius)",
  "--ui-segmented-item-inner-radius": "var(--sys-control-radius)",
  "--ui-segmented-item-height": "28px",
  "--ui-segmented-item-sm-height": "26px",
  "--ui-segmented-item-padding-x": "12px",
  "--ui-segmented-item-sm-padding-x": "10px",
  "--ui-segmented-item-bg": "transparent",
  "--ui-segmented-item-hover-bg": "color-mix(in srgb, var(--sys-on-surface) 4.5%, transparent)",
  "--ui-segmented-item-active-color": "var(--sys-on-surface)",
  "--ui-segmented-item-active-shadow": "0 1px 3px color-mix(in srgb, var(--sys-scrim) 10%, transparent), inset 0 0 0 1px color-mix(in srgb, var(--sys-on-surface) 6%, transparent)",
  "--ui-focus-outline-color": "var(--sys-on-surface)",
  "--ui-focus-shadow": "0 0 0 1px var(--sys-surface)",
  "--ui-icon-btn-size": "32px",
  "--ui-icon-btn-sm-size": "28px",
  "--ui-split-gap": "1px",
  "--ui-split-height": "32px",
  "--ui-split-trailing-width": "32px",
  "--ui-split-leading-radius": "var(--sys-control-radius) 0 0 var(--sys-control-radius)",
  "--ui-split-trailing-radius": "0 var(--sys-control-radius) var(--sys-control-radius) 0",
  "--ui-split-inner-hover-radius": "0px",
  "--ui-split-inner-active-radius": "0px",
  "--ui-badge-radius": "var(--sys-control-radius)",
  "--ui-badge-padding-x": "8px",
  "--ui-badge-font-size": "12px",
  "--ui-badge-weight": "500",
  "--ui-badge-primary-bg": "color-mix(in srgb, var(--sys-primary) 12%, transparent)",
  "--ui-badge-primary-color": "var(--sys-primary)",
  "--ui-badge-secondary-bg": "var(--sys-secondary-container)",
  "--ui-badge-secondary-color": "var(--sys-on-secondary-container)",
  "--ui-badge-tertiary-bg": "var(--sys-tertiary-container)",
  "--ui-badge-tertiary-color": "var(--sys-on-tertiary-container)",
  "--ui-chip-min-height": "30px",
  "--ui-chip-padding-x": "12px",
  "--ui-chip-radius": "var(--sys-control-radius)",
  "--ui-chip-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 76%, transparent)",
  "--ui-chip-border-color": "color-mix(in srgb, var(--sys-on-surface) 8%, transparent)",
  "--ui-chip-color": "var(--sys-on-surface)",
  "--ui-chip-hover-bg": "var(--sys-surface-container-lowest)",
  "--ui-chip-hover-border-color": "color-mix(in srgb, var(--sys-on-surface) 14%, transparent)",
  "--ui-chip-active-bg": "var(--sys-primary)",
  "--ui-chip-active-color": "var(--sys-on-primary)",
  "--ui-chip-active-border-color": "var(--sys-primary)",
  "--ui-progress-fill-height": "max(4px, var(--sys-progress-track-height))",
  "--ui-meter-height": "6px",
  "--ui-meter-secondary": "color-mix(in srgb, var(--sys-secondary) 64%, var(--sys-surface))",
  "--ui-progress-gap": "0px",
  "--ui-progress-stop-size": "0px",
  "--ui-progress-track-bg": "color-mix(in srgb, var(--sys-on-surface) 22%, transparent)",
  "--ui-progress-radius": "var(--sys-shape-full)",
  "--ui-spinner-size": "32px",
  "--ui-spinner-inline-size": "16px",
  "--ui-switch-width": "40px",
  "--ui-switch-height": "20px",
  "--ui-switch-sm-width": "34px",
  "--ui-switch-sm-height": "18px",
  "--ui-switch-border-width": "1px",
  "--ui-switch-bg": "transparent",
  "--ui-switch-outline": "color-mix(in srgb, var(--sys-on-surface) 44%, transparent)",
  "--ui-switch-thumb": "color-mix(in srgb, var(--sys-on-surface) 62%, transparent)",
  "--ui-switch-rest-scale": "1",
  "--ui-search-dialog-radius": "var(--sys-search-radius)",
  "--ui-search-trigger-bg": "var(--ui-field-bg)",
  "--ui-search-trigger-border": "var(--sys-border-width) solid var(--ui-field-border-color)",
  "--ui-search-trigger-height": "34px",
  "--ui-search-trigger-radius": "var(--sys-search-radius)",
  "--ui-field-radius": "var(--sys-control-radius)",
  "--ui-field-border-color": "color-mix(in srgb, var(--sys-on-surface) 10%, transparent)",
  "--ui-field-border-bottom-color": "var(--sys-outline)",
  "--ui-field-focus-border-color": "color-mix(in srgb, var(--sys-on-surface) 14%, transparent)",
  "--ui-field-focus-shadow": "inset 0 -1px 0 0 var(--sys-primary)",
  "--ui-field-stepper-btn-radius": "var(--sys-control-radius)",
  "--ui-checkbox-size": "20px",
  "--ui-checkbox-radius": "var(--sys-control-radius)",
  "--ui-checkbox-border-width": "1px",
  "--ui-checkbox-border-color": "color-mix(in srgb, var(--sys-on-surface) 44%, transparent)",
  "--ui-checkbox-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 86%, transparent)",
  "--ui-checkbox-hover-border-color": "color-mix(in srgb, var(--sys-on-surface) 58%, transparent)",
  "--ui-checkbox-hover-bg": "color-mix(in srgb, var(--sys-on-surface) 5%, var(--sys-surface-container-lowest))",
  "--ui-checkbox-check-inset": "2px",
  "--ui-radio-border-width": "1px",
  "--ui-radio-border-color": "color-mix(in srgb, var(--sys-on-surface) 44%, transparent)",
  "--ui-radio-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 86%, transparent)",
  "--ui-radio-checked-border-width": "5px",
  "--ui-radio-checked-bg": "var(--sys-on-primary)",
  "--ui-radio-dot-display": "none",
  "--ui-disclosure-radius": "var(--sys-flyout-radius)",
  "--ui-disclosure-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) var(--sys-card-opacity), transparent)",
  "--ui-alert-radius": "var(--sys-control-radius)",
  "--ui-alert-border": "1px solid transparent",
  "--ui-alert-close-radius": "var(--sys-control-radius)",
  "--ui-specular-rim": "none",
  "--ui-ambient-glow": "none",
  "--ui-release-inline-close-display": "none",
  "--ui-release-floating-close-display": "inline-flex",
  "--ui-release-close-radius": "var(--sys-flyout-radius)",
  "--ui-release-badge-radius": "var(--sys-control-radius)",
  "--ui-release-action-height": "34px",
  "--ui-release-action-radius": "var(--sys-control-radius)",
  "--ui-release-action-bg": "color-mix(in srgb, var(--sys-on-surface) 2.5%, var(--sys-surface))",
  "--ui-release-action-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 10%, transparent)",
  "--ui-release-action-border-bottom": "color-mix(in srgb, var(--sys-on-surface) 20%, transparent)",
  "--ui-release-action-hover-bg": "color-mix(in srgb, var(--sys-on-surface) 6%, var(--sys-surface))",
  "--ui-release-action-active-bg": "color-mix(in srgb, var(--sys-on-surface) 9%, var(--sys-surface))",
  "--ui-release-action-active-border-bottom": "color-mix(in srgb, var(--sys-on-surface) 10%, transparent)",
  "--ui-release-action-active-color": "var(--sys-on-surface-variant)",
};

const cardSurface = "color-mix(in srgb, var(--sys-surface-container-lowest) var(--sys-card-opacity), transparent)";
const surfaceHover = "color-mix(in srgb, var(--sys-surface-container-lowest) 92%, transparent)";
const lightDefaults: Record<ModeKey, string> = {
  "--ui-turn-user-bg": "color-mix(in srgb, var(--sys-secondary-container) 56%, var(--sys-surface-container-low))",
  "--ui-turn-model-bg": "var(--sys-surface-container-lowest)",
  "--ui-turn-bubble-bg": "color-mix(in srgb, var(--sys-primary) 10%, var(--sys-surface-container-lowest))",
  "--ui-turn-bubble-border": "var(--sys-border-width) solid color-mix(in srgb, var(--sys-primary) 16%, transparent)",
  "--ui-select-trigger-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 80%, transparent)",
  "--ui-rail-bg": "color-mix(in srgb, var(--sys-surface) 88%, transparent)",
  "--ui-rail-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 7%, transparent)",
  "--ui-rail-item-active-bg": "color-mix(in srgb, var(--sys-on-surface) 6.5%, transparent)",
  "--ui-rail-item-active-color": "var(--sys-on-surface)",
  "--ui-rail-shadow": "var(--ui-specular-rim)",
  "--ui-dock-bar-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 94%, transparent)",
  "--ui-dock-bar-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 8%, transparent)",
  "--ui-dock-bar-shadow": "var(--ui-specular-rim)",
  "--ui-action-bg": "transparent",
  "--ui-action-back-bg": "var(--ui-action-bg)",
  "--ui-action-back-hover-bg": "color-mix(in srgb, var(--sys-on-surface) 6%, transparent)",
  "--ui-action-shadow": "none",
  "--ui-light-color": "color-mix(in srgb, var(--sys-primary) 18%, transparent)",
  "--ui-light-rim-color": "var(--sys-primary)",
  "--ui-dialog-bg": "var(--sys-surface-container-lowest)",
  "--ui-confirm-actions-bg": "var(--sys-surface-container-low)",
  "--ui-flyout-bg": "color-mix(in srgb, var(--sys-menu-surface) 96%, transparent)",
  "--ui-flyout-border-color": "color-mix(in srgb, var(--sys-on-surface) 9%, transparent)",
  "--ui-flyout-border-width": "1px",
  "--ui-confirm-bg": "var(--ui-dialog-bg)",
  "--ui-card-bg": cardSurface,
  "--ui-card-bg-lowest": cardSurface,
  "--ui-card-bg-low": cardSurface,
  "--ui-card-bg-high": cardSurface,
  "--ui-card-bg-highest": cardSurface,
  "--ui-card-border": "var(--sys-border-width) solid color-mix(in srgb, var(--sys-on-surface) 7%, transparent)",
  "--ui-card-shadow": "none",
  "--ui-card-hover-bg": surfaceHover,
  "--ui-card-hover-border-color": "color-mix(in srgb, var(--sys-on-surface) 13%, transparent)",
  "--ui-segmented-item-active-bg": "var(--sys-surface-container-lowest)",
  "--ui-selectable-bg": cardSurface,
  "--ui-selectable-hover-bg": surfaceHover,
  "--ui-selectable-selected-bg": "color-mix(in srgb, var(--sys-primary) 9%, var(--sys-surface-container-lowest))",
  "--ui-badge-neutral-bg": "color-mix(in srgb, var(--sys-on-surface) 6%, transparent)",
  "--ui-field-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 86%, transparent)",
  "--ui-field-focus-bg": "var(--sys-surface-container-lowest)",
  "--ui-disclosure-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 8%, transparent)",
  "--ui-alert-info-bg": "var(--sys-secondary-container)",
  "--ui-alert-info-color": "var(--sys-on-secondary-container)",
  "--ui-alert-info-border-color": "transparent",
  "--ui-alert-info-icon-color": "var(--sys-on-secondary-container)",
  "--ui-alert-success-bg": "color-mix(in srgb, var(--sys-success) 15%, var(--sys-surface-container-low))",
  "--ui-alert-success-color": "var(--sys-on-surface)",
  "--ui-alert-success-border-color": "transparent",
  "--ui-alert-success-icon-color": "var(--sys-success)",
  "--ui-alert-warning-bg": "color-mix(in srgb, var(--sys-warning) 16%, var(--sys-surface-container-low))",
  "--ui-alert-warning-color": "var(--sys-on-surface)",
  "--ui-alert-warning-border-color": "transparent",
  "--ui-alert-warning-icon-color": "var(--sys-warning)",
  "--ui-alert-error-bg": "var(--sys-error-container)",
  "--ui-alert-error-color": "var(--sys-on-error-container)",
  "--ui-alert-error-border-color": "transparent",
  "--ui-alert-error-icon-color": "var(--sys-on-error-container)",
};
const darkDefaults: Record<ModeKey, string> = {
  ...lightDefaults,
  "--ui-turn-user-bg": "color-mix(in srgb, var(--sys-secondary-container) 45%, var(--sys-surface-container))",
  "--ui-turn-model-bg": "var(--sys-surface-container)",
  "--ui-turn-bubble-bg": "color-mix(in srgb, var(--sys-primary) 16%, var(--sys-surface-container-lowest))",
  "--ui-turn-bubble-border": "var(--sys-border-width) solid color-mix(in srgb, var(--sys-primary) 22%, transparent)",
  "--ui-rail-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 8%, transparent)",
  "--ui-rail-item-active-bg": "color-mix(in srgb, var(--sys-on-surface) 9%, transparent)",
  "--ui-dock-bar-bg": "color-mix(in srgb, var(--sys-surface-container) 94%, transparent)",
  "--ui-dock-bar-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 10%, transparent)",
  "--ui-light-color": "#FFFFFF42",
  "--ui-light-rim-color": "#FFFFFF",
  "--ui-dialog-bg": "var(--sys-surface-container)",
  "--ui-confirm-actions-bg": "var(--sys-surface-container-lowest)",
  "--ui-card-hover-bg": "color-mix(in srgb, var(--sys-surface-container) 88%, transparent)",
  "--ui-card-hover-border-color": "color-mix(in srgb, var(--sys-on-surface) 15%, transparent)",
  "--ui-segmented-item-active-bg": "var(--sys-surface-container-high)",
  "--ui-badge-neutral-bg": "color-mix(in srgb, var(--sys-on-surface) 6%, transparent)",
  "--ui-field-bg": "color-mix(in srgb, var(--sys-surface-container-lowest) 86%, transparent)",
  "--ui-field-focus-bg": "var(--sys-surface-container-lowest)",
  "--ui-disclosure-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 8%, transparent)",
  "--ui-alert-info-bg": "var(--sys-secondary-container)",
  "--ui-alert-info-color": "var(--sys-on-secondary-container)",
  "--ui-alert-info-border-color": "transparent",
  "--ui-alert-info-icon-color": "var(--sys-on-secondary-container)",
  "--ui-alert-success-bg": "color-mix(in srgb, var(--sys-success) 18%, var(--sys-surface-container))",
  "--ui-alert-success-color": "var(--sys-on-surface)",
  "--ui-alert-success-border-color": "transparent",
  "--ui-alert-success-icon-color": "var(--sys-success)",
  "--ui-alert-warning-bg": "color-mix(in srgb, var(--sys-warning) 18%, var(--sys-surface-container))",
  "--ui-alert-warning-color": "var(--sys-on-surface)",
  "--ui-alert-warning-border-color": "transparent",
  "--ui-alert-warning-icon-color": "var(--sys-warning)",
  "--ui-alert-error-bg": "var(--sys-error-container)",
  "--ui-alert-error-color": "var(--sys-on-error-container)",
  "--ui-alert-error-border-color": "transparent",
  "--ui-alert-error-icon-color": "var(--sys-on-error-container)",
};

// 每类值只允许一个封闭的语法。不能拼接选择器、额外声明、url 或其他组件的变量。
const colors = new Set(SYSTEM_COLOR_KEYS.map(key => `var(${key})`));
const isColorAtom = (s: string) => colors.has(s) || s === "transparent" || /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(s);
function isColor(s: string): boolean {
  if (isColorAtom(s)) return true;
  const mix = /^color-mix\(in srgb, ([^ ,]+) ([^ ,]+), ([^ ,]+)\)$/.exec(s);
  if (!mix || !isColorAtom(mix[1]) || !isColorAtom(mix[3])) return false;
  return mix[2] === "var(--sys-card-opacity)" ||
    (/^\d+(?:\.\d+)?%$/.test(mix[2]) && Number.parseFloat(mix[2]) <= 100);
}
function isPixels(value: string, min: number, max: number): boolean {
  const px = /^(\d{1,3}(?:\.\d+)?)px$/.exec(value);
  return !!px && Number(px[1]) >= min && Number(px[1]) <= max;
}
function isValue(key: string, value: string): boolean {
  if (key === "--ui-rail-gap" || key === "--ui-dock-bar-gap") return isPixels(value, 0, 16);
  if (/^(?:--ui-(?:icon-btn(?:-sm)?-size|split-(?:gap|height|trailing-width)|chip-min-height|badge-padding-x|checkbox-size|checkbox-border-width|checkbox-check-inset|radio-border-width|radio-checked-border-width))$/.test(key)) {
    return isPixels(value, 0, 128);
  }
  if (key === "--ui-spinner-size") return isPixels(value, 20, 64);
  if (key === "--ui-spinner-inline-size") return isPixels(value, 12, 20);
  if (key === "--ui-meter-height") return isPixels(value, 1, 16);
  if (key === "--ui-progress-fill-height") return isPixels(value, 1, 16) || value === "var(--sys-progress-track-height)";
  if (key === "--ui-progress-gap" || key === "--ui-progress-stop-size") return isPixels(value, 0, 8);
  if (key === "--ui-search-trigger-height") return isPixels(value, 28, 44);
  if (key === "--ui-switch-width") return isPixels(value, 36, 60);
  if (key === "--ui-switch-height") return isPixels(value, 18, 30);
  if (key === "--ui-switch-sm-width") return isPixels(value, 30, 48);
  if (key === "--ui-switch-sm-height") return isPixels(value, 16, 24);
  if (key === "--ui-switch-border-width") return isPixels(value, 0, 2);
  if (key === "--ui-switch-rest-scale") return /^(?:0\.[6-9]\d?|1)$/.test(value);
  if (key.startsWith("--ui-search-") && key.endsWith("-radius") && value === "var(--sys-search-radius)") return true;
  if (key === "--ui-action-back-size") return isPixels(value, 28, 44);
  if (key === "--ui-rail-indicator-width") return isPixels(value, 0, 5);
  if (key === "--ui-light-size" || key === "--ui-light-rim-size") return isPixels(value, 16, 240);
  if (key === "--ui-confirm-width") return isPixels(value, 280, 760);
  if (key.endsWith("-title-size")) return isPixels(value, 14, 32);
  if (key === "--ui-confirm-gap") return isPixels(value, 0, 32);
  if (key === "--ui-flyout-padding") return isPixels(value, 0, 32);
  if (key === "--ui-menu-item-min-height" || key === "--ui-select-trigger-height") return isPixels(value, 24, 72);
  if (key === "--ui-flyout-border-width") return /^[0-3]px$/.test(value);
  if (key === "--ui-dialog-backdrop-filter" || key.endsWith("-backdrop")) {
    return value === "none" || /^blur\((?:var\(--sys-backdrop-blur\)|(?:\d|[1-5]\d|6[0-4])px)\)(?: saturate\((?:[1-2]?\d\d|300)%\))?$/.test(value);
  }
  if (key === "--ui-dialog-bg" || key === "--ui-confirm-bg") {
    return /^#[\da-f]{6}$/i.test(value) || (colors.has(value) && value.startsWith("var(--sys-surface"));
  }
  if (/^--ui-(?:confirm|dialog|menu)-.*-padding$/.test(key)) {
    const lengths = value.split(" ");
    return lengths.length <= (key === "--ui-menu-item-padding" ? 2 : 3) &&
      lengths.every(length => isPixels(length, 0, 48));
  }
  if (key === "--ui-split-leading-radius" || key === "--ui-split-trailing-radius") {
    return value.split(" ").length === 4 && value.split(" ").every(part =>
      /^(?:0|\d{1,4}(?:\.\d+)?px|var\(--sys-(?:shape-(?:xs|sm|md|lg|xl|pill-btn|full)|control-radius|flyout-radius)\))$/.test(part),
    );
  }
  if (key.endsWith("-font-size")) return isPixels(value, 8, 32);
  if (key.endsWith("-display")) return /^(?:none|block|inline-flex)$/.test(value);
  if (key.endsWith("-radius") || key.startsWith("--ui-card-radius-")) {
    return /^(?:\d{1,4}(?:\.\d+)?px|var\(--sys-(?:shape-(?:xs|sm|md|lg|xl|pill-btn|full)|control-radius|flyout-radius)\))$/.test(value);
  }
  if (key.endsWith("-weight")) return /^(?:[1-9]00|var\(--sys-weight-label\))$/.test(value);
  if (key.endsWith("-opacity")) return /^(?:0(?:\.\d+)?|1)$/.test(value);
  if (key.endsWith("-height") || key.includes("-padding")) {
    const px = /^(\d{1,3}(?:\.\d+)?)px$/.exec(value);
    return !!px && Number(px[1]) <= 128 && (!key.endsWith("-height") || Number(px[1]) > 0);
  }
  if (key.endsWith("-shadow") || key === "--ui-specular-rim" || key === "--ui-ambient-glow") {
    if (value === "none") return true;
    const layers = value.split(/, (?=inset |[-\d])/);
    return layers.length <= 2 && layers.every(layer => {
      // 第三个长度（模糊半径）不可为负；仅在它存在时才允许第四个长度（扩展半径）。
      const m = /^(?:inset )?(?:(?:0|-?\d{1,2}px) ){2}(?:(?:0|\d{1,2}px) (?:(?:0|-?\d{1,2}px) )?)?(.+)$/.exec(layer);
      return !!m && isColor(m[1]);
    });
  }
  if ((key.endsWith("-border") || key.endsWith("-border-top")) && key !== "--ui-card-selected-border") {
    const m = /^(?:[0-3]px|var\(--sys-border-width\)) solid (.+)$/.exec(value);
    return value === "0" || (!!m && isColor(m[1]));
  }
  return isColor(value);
}

const scopes = new Set(["shared", "light", "dark"]);

function readTokens<K extends string>(
  raw: unknown, scope: string, defaults: Record<K, string>,
): Partial<Record<K, string>> {
  const fields = assertPlainObject(raw, `ui.${scope}`);
  const tokens: Partial<Record<K, string>> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!Object.hasOwn(defaults, key)) throw new Error(`ui.${scope} 未授权令牌：${key}`);
    if (typeof value !== "string" || value.length > 240 || !isValue(key, value)) {
      throw new Error(`ui.${scope}.${key} 的值不符合令牌契约`);
    }
    tokens[key as K] = value;
  }
  return tokens;
}

export function validateUi(raw: unknown): ThemeUi | undefined {
  if (raw === undefined) return;
  const obj = assertPlainObject(raw, "ui");
  assertAllowedKeys(obj, scopes, "ui");
  return {
    shared: readTokens(obj.shared, "shared", sharedDefaults),
    light: readTokens(obj.light, "light", lightDefaults),
    dark: readTokens(obj.dark, "dark", darkDefaults),
  };
}

export function validateCapabilities(raw: unknown): ThemeCapabilities | undefined {
  if (raw === undefined) return;
  const out: ThemeCapabilities = {};
  for (const [key, value] of Object.entries(assertPlainObject(raw, "capabilities"))) {
    if (key === "iconSet" && typeof value === "string" && THEME_ICON_SET_IDS.includes(value as ThemeIconSetId)) {
      out.iconSet = value as ThemeIconSetId;
    } else if (key === "pointLight" && typeof value === "boolean") out.pointLight = value;
    else if (key === "pointLightTargets") {
      if (!Array.isArray(value) || !value.length || value.length > LIGHT_TARGETS.length ||
          new Set(value).size !== value.length || !value.every(role => LIGHT_TARGETS.includes(role))) {
        throw new Error("capabilities.pointLightTargets 只允许不重复的光效表面");
      }
      out.pointLightTargets = [...value];
    } else if (key === "menuIndicator" && (value === "bar" || value === "check")) out.menuIndicator = value;
    else if (key === "loadingIndicator" && (value === "ring" || value === "morph")) out.loadingIndicator = value;
    else if (key === "cardHover" && (value === "overlay" || value === "surface")) out.cardHover = value;
    else throw new Error(`capabilities.${key} 不是已登记的能力或取值`);
  }
  return out;
}

export function resolveControlTokens(raw?: ThemeUi) {
  // 预编译索引和本地快照也会到达此处，不能只在导入文件时校验。
  const ui = validateUi(raw);
  return {
    shared: { ...sharedDefaults, ...ui?.shared },
    light: { ...lightDefaults, ...ui?.light },
    dark: { ...darkDefaults, ...ui?.dark },
  };
}
