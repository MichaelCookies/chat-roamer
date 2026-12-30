import { assertPlainObject } from "./theme-fields";
import type { ThemeIconSetId } from "./theme-contract";
import type { ThemeCapabilities, ThemeUi } from "./theme-ui";
import {
  DEFAULT_TYPOGRAPHY_TOKENS, type MotionPreset, type ThemeShapeScale, type ThemeMotionSystem,
  type ThemeElevationTokens,
} from "./theme-types-defaults";

// beta2 也使用 schemaVersion 3。只有旧字段本身能标识这种输入，不能按包名或版本猜测。
const legacyMaterials = { mica: "accent", immersive: "accent", flat: "flat", tonal: "tonal" } as const;
const legacyFocus = {
  "md3-outline": { "--ui-focus-outline-color": "var(--sys-primary)", "--ui-focus-shadow": "none" },
  "fluent-dual-ring": { "--ui-focus-outline-color": "var(--sys-on-surface)", "--ui-focus-shadow": "0 0 0 1px var(--sys-surface)" },
};

function lookup<T extends Record<string, unknown>>(map: T, value: unknown, key: string) {
  if (value === undefined) return;
  if (typeof value !== "string" || !Object.hasOwn(map, value)) {
    throw new Error(`craft.${key} 仅允许 ${Object.keys(map).join("、")}`);
  }
  return map[value as keyof T];
}

export function readLegacyCraft(raw: unknown) {
  if (raw === undefined) return {};
  const { surfaceMaterial, controlChrome, focusRingStyle, ...craft } = assertPlainObject(raw, "craft");
  const paletteMode = lookup(legacyMaterials, surfaceMaterial, "surfaceMaterial");
  const focus = lookup(legacyFocus, focusRingStyle, "focusRingStyle");
  const controls = lookup(legacyControls, controlChrome, "controlChrome");
  return { craft, paletteMode, focus, controls };
}

// 已安装包不会随应用更新被覆盖。只给旧输入补齐原有缺省值，显式声明始终优先。
export function adaptLegacyPresentation(
  legacy: ReturnType<typeof readLegacyCraft>, ui?: ThemeUi, capabilities?: ThemeCapabilities,
) {
  const defaults = legacy.controls?.defaults;
  return {
    defaults,
    capabilities: legacy.controls ? { iconSet: legacy.controls.iconSet, ...defaults?.capabilities, ...capabilities } : capabilities,
    ui: defaults || legacy.focus ? {
      shared: { ...defaults?.ui.shared, ...legacy.focus, ...ui?.shared },
      light: { ...defaults?.ui.light, ...ui?.light },
      dark: { ...defaults?.ui.dark, ...ui?.dark },
    } : ui,
  };
}

const spatialFastPreset: MotionPreset = {
  duration: 200,
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  standardEasing: "cubic-bezier(0.2, 0, 0, 1)",
  distance: 8,
  scale: 0.98,
  track: "spatial",
};

const spatialDefaultPreset: MotionPreset = {
  duration: 240,
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  standardEasing: "cubic-bezier(0.2, 0, 0, 1)",
  distance: 12,
  scale: 1,
  track: "spatial",
};

const spatialSlowPreset: MotionPreset = {
  duration: 300,
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  standardEasing: "cubic-bezier(0.2, 0, 0, 1)",
  distance: 16,
  scale: 0.98,
  track: "spatial",
};

const effectFastPreset: MotionPreset = {
  duration: 150,
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  distance: 0,
  scale: 0.98,
  track: "effect",
};

const effectDefaultPreset: MotionPreset = {
  duration: 220,
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  distance: 0,
  scale: 0.98,
  track: "effect",
};

const effectSlowPreset: MotionPreset = {
  duration: 300,
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  distance: 0,
  scale: 1,
  track: "effect",
};

const DEFAULT_SHAPE_SCALE: ThemeShapeScale = {
  xs: "4px",
  sm: "8px",
  md: "12px",
  lg: "20px",
  xl: "24px",
  pillBtn: "24px",
  pressed: "10px",
  selected: "12px",
  full: "9999px",
};

const DEFAULT_ELEVATION_TOKENS: ThemeElevationTokens = {
  cardLight: "0 1px 2px color-mix(in srgb, var(--sys-scrim) 4%, transparent)",
  menu: "0 8px 24px color-mix(in srgb, var(--sys-scrim) 22%, transparent)",
  dialog: "0 16px 40px color-mix(in srgb, var(--sys-scrim) 28%, transparent)",
  darkAtmospherePercent: 22,
};

const DEFAULT_MOTION_SYSTEM: ThemeMotionSystem = {
  standardDurationScale: 0.8,
  exitEasing: "cubic-bezier(0.3, 0, 1, 1)",
  exitFastDuration: 140,
  exitDefaultDuration: 160,
  menuExitDistance: 4,
  menuExitScale: 0.96,
  panelExitScale: 0.97,
  pageDuration: 180,
  pageDistance: 6,
  presets: {
    spatialFast: spatialFastPreset,
    spatialDefault: spatialDefaultPreset,
    spatialSlow: spatialSlowPreset,
    effectFast: effectFastPreset,
    effectDefault: effectDefaultPreset,
    effectSlow: effectSlowPreset,
    menu: { ...spatialFastPreset, duration: 180, distance: 6, scale: 0.96 },
    panel: { ...spatialDefaultPreset, duration: 220, distance: 8, scale: 0.97 },
    feedback: { ...effectDefaultPreset, distance: 0, scale: 0.98 },
  },
};

const legacyDefaults = {
  shape: DEFAULT_SHAPE_SCALE,
  typography: DEFAULT_TYPOGRAPHY_TOKENS,
  elevation: DEFAULT_ELEVATION_TOKENS,
  motion: DEFAULT_MOTION_SYSTEM,
  layout: { panelRadiusPx: 12 },
  craft: {
    navChrome: "rail-pill", borderWidth: 0, controlRadius: 9999, searchRadius: 9999,
    flyoutRadius: 20, backdropBlur: 0, cardOpacity: 100, specularRimStrength: 0,
    ambientGlowStrength: 0, progressTrackHeight: 10, headerChrome: "elevated",
    turnLayout: "cards", settingsLayout: "separated", dialogLayout: "command-bar",
  },
  capabilities: { loadingIndicator: "morph" },
  ui: {
    "shared": {
      "--ui-focus-outline-color": "var(--sys-primary)",
      "--ui-focus-shadow": "none",
      "--ui-icon-btn-size": "40px",
      "--ui-icon-btn-sm-size": "36px",
      "--ui-split-gap": "2px",
      "--ui-split-height": "40px",
      "--ui-split-trailing-width": "40px",
      "--ui-split-leading-radius": "999px 4px 4px 999px",
      "--ui-split-trailing-radius": "4px 999px 999px 4px",
      "--ui-split-inner-hover-radius": "10px",
      "--ui-split-inner-active-radius": "14px",
      "--ui-badge-radius": "var(--sys-shape-full)",
      "--ui-badge-padding-x": "9px",
      "--ui-badge-font-size": "13px",
      "--ui-badge-weight": "var(--sys-weight-label)",
      "--ui-badge-primary-bg": "var(--sys-primary-container)",
      "--ui-badge-primary-color": "var(--sys-on-primary-container)",
      "--ui-chip-min-height": "36px",
      "--ui-chip-padding-x": "16px",
      "--ui-chip-radius": "var(--sys-shape-pill-btn)",
      "--ui-chip-bg": "var(--sys-surface-container-low)",
      "--ui-chip-border-color": "var(--sys-outline-variant)",
      "--ui-chip-color": "var(--sys-on-surface-variant)",
      "--ui-chip-hover-bg": "var(--sys-surface-container-high)",
      "--ui-chip-hover-border-color": "var(--sys-outline-variant)",
      "--ui-chip-active-bg": "var(--sys-secondary-container)",
      "--ui-chip-active-color": "var(--sys-on-secondary-container)",
      "--ui-chip-active-border-color": "transparent",
      "--ui-spinner-size": "38px",
      "--ui-spinner-inline-size": "16px",
      "--ui-progress-fill-height": "var(--sys-progress-track-height)",
      "--ui-progress-gap": "4px",
      "--ui-meter-height": "7px",
      "--ui-progress-stop-size": "4px",
      "--ui-progress-track-bg": "var(--sys-secondary-container)",
      "--ui-switch-width": "48px",
      "--ui-switch-height": "28px",
      "--ui-switch-sm-width": "38px",
      "--ui-switch-sm-height": "22px",
      "--ui-switch-border-width": "2px",
      "--ui-switch-bg": "var(--sys-surface-container-highest)",
      "--ui-switch-outline": "var(--sys-outline)",
      "--ui-switch-thumb": "var(--sys-outline)",
      "--ui-switch-rest-scale": "0.7",
      "--ui-search-trigger-bg": "var(--sys-surface-container-high)",
      "--ui-search-trigger-border": "0",
      "--ui-search-trigger-height": "38px",
      "--ui-search-dialog-radius": "var(--sys-shape-md)",
      "--ui-field-radius": "var(--sys-shape-md)",
      "--ui-field-border-color": "var(--sys-outline-variant)",
      "--ui-field-border-bottom-color": "var(--sys-outline-variant)",
      "--ui-field-focus-border-color": "var(--sys-primary)",
      "--ui-field-focus-shadow": "0 0 0 1px var(--sys-primary)",
      "--ui-field-stepper-btn-radius": "var(--sys-shape-sm)",
      "--ui-checkbox-size": "18px",
      "--ui-checkbox-radius": "2px",
      "--ui-checkbox-border-width": "2px",
      "--ui-checkbox-border-color": "var(--sys-on-surface-variant)",
      "--ui-checkbox-bg": "transparent",
      "--ui-checkbox-hover-border-color": "var(--sys-on-surface)",
      "--ui-checkbox-hover-bg": "color-mix(in srgb, var(--sys-on-surface) 6%, transparent)",
      "--ui-checkbox-check-inset": "1px",
      "--ui-radio-border-width": "2px",
      "--ui-radio-border-color": "var(--sys-on-surface-variant)",
      "--ui-radio-bg": "transparent",
      "--ui-radio-checked-border-width": "2px",
      "--ui-radio-checked-bg": "transparent",
      "--ui-radio-dot-display": "block",
      "--ui-disclosure-radius": "var(--sys-shape-md)",
      "--ui-disclosure-bg": "var(--sys-surface-container-low)",
      "--ui-alert-radius": "var(--sys-shape-md)",
      "--ui-alert-border": "0",
      "--ui-alert-close-radius": "var(--sys-shape-full)",
      "--ui-release-inline-close-display": "inline-flex",
      "--ui-release-floating-close-display": "none",
      "--ui-release-badge-radius": "6px",
      "--ui-release-action-height": "36px",
      "--ui-release-action-radius": "var(--sys-shape-full)",
      "--ui-release-action-bg": "color-mix(in srgb, var(--sys-on-surface) 3%, var(--sys-surface-container-lowest))",
      "--ui-release-action-border": "1px solid color-mix(in srgb, var(--sys-on-surface) 14%, transparent)",
      "--ui-release-action-border-bottom": "color-mix(in srgb, var(--sys-on-surface) 14%, transparent)",
      "--ui-release-action-hover-bg": "color-mix(in srgb, var(--sys-on-surface) 7%, var(--sys-surface-container-lowest))",
      "--ui-release-action-active-bg": "color-mix(in srgb, var(--sys-on-surface) 9%, var(--sys-surface-container-lowest))"
    },
    "light": {
      "--ui-badge-neutral-bg": "var(--sys-surface-container)",
      "--ui-field-bg": "var(--sys-surface-container-low)",
      "--ui-field-focus-bg": "var(--sys-surface-container-low)",
      "--ui-disclosure-border": "1px solid color-mix(in srgb, var(--sys-outline-variant) 70%, transparent)"
    },
    "dark": {
      "--ui-badge-neutral-bg": "var(--sys-surface-container-highest)",
      "--ui-field-bg": "var(--sys-surface-container)",
      "--ui-field-focus-bg": "var(--sys-surface-container)",
      "--ui-disclosure-border": "0"
    }
  },
} as const;
const legacyControls: Record<string, { iconSet: ThemeIconSetId; defaults?: typeof legacyDefaults }> = {
  fluent: { iconSet: "fluent" },
  md3: { iconSet: "md3", defaults: legacyDefaults },
};
