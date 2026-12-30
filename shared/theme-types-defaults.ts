import type { ThemePresentation } from "./theme-ui";
import {
  TonalPalette,
  hexFromArgb,
} from "@material/material-color-utilities";
import {
  ALL_DECLARED_CSS_VARS,
  CRAFT_COLOR_CSS_KEY,
  THEME_COLOR_ROLE_KEYS,
  THEME_CAPABILITY_CONTRACT,
  THEME_CRAFT_COLOR_KEYS,
  ThemeContractError,
  validateCssVarReferences,
  validateThemeCapabilities,
  validateTier2TokenPayload,
  type ThemeCapabilityAttrs,
} from "./theme-contract";

export {
  ALL_DECLARED_CSS_VARS,
  CRAFT_COLOR_CSS_KEY,
  THEME_COLOR_ROLE_KEYS,
  THEME_CAPABILITY_CONTRACT,
  THEME_CRAFT_COLOR_KEYS,
  ThemeContractError,
  validateCssVarReferences,
  validateThemeCapabilities,
  validateTier2TokenPayload,
  type ThemeCapabilityAttrs,
};

export const SAFE_STYLE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
export type SurfaceStyleId = string;

export function isValidSurfaceStyleId(raw: unknown): raw is SurfaceStyleId {
  return (
    typeof raw === "string" &&
    SAFE_STYLE_ID_RE.test(raw) &&
    raw !== "default" &&
    raw !== "constructor" &&
    raw !== "prototype" &&
    raw !== "__proto__"
  );
}

export type MotionPresetName =
  | "spatialFast"
  | "spatialDefault"
  | "spatialSlow"
  | "effectFast"
  | "effectDefault"
  | "effectSlow"
  | "menu"
  | "panel"
  | "feedback";

export type ThemeCraftColorKey = (typeof THEME_CRAFT_COLOR_KEYS)[number];
export type ThemeCraftModeColors = Record<ThemeCraftColorKey, string>;

export type ThemeNavChrome = "rail-compact" | "rail-pill";
export type ThemeHeaderChrome = "elevated" | "seamless";
export type ThemeTurnLayout = "cards" | "bubble-stream";
export type ThemeSettingsLayout = "separated" | "grouped";
export type ThemeDialogLayout = "command-bar" | "choice-confirm";
export type ThemePackOrigin = "fallback" | "bundled" | "user";
export type StyleColorSystemMode = "default" | "custom";

export interface CraftTokens {
  surfaceStyle: SurfaceStyleId;
  navChrome: ThemeNavChrome;
  borderWidth: number;
  controlRadius: number;
  searchRadius: number;
  flyoutRadius: number;
  backdropBlur: number;
  cardOpacity: number;
  specularRimStrength: number;
  ambientGlowStrength: number;
  progressTrackHeight: number;
  headerChrome: ThemeHeaderChrome;
  turnLayout: ThemeTurnLayout;
  settingsLayout: ThemeSettingsLayout;
  dialogLayout: ThemeDialogLayout;
  light: ThemeCraftModeColors;
  dark: ThemeCraftModeColors;
}

export interface CraftSeedSpec {
  surfaceStyle?: SurfaceStyleId;
  navChrome?: ThemeNavChrome;
  borderWidth?: number;
  controlRadius?: number;
  searchRadius?: number;
  flyoutRadius?: number;
  backdropBlur?: number;
  cardOpacity?: number;
  specularRimStrength?: number;
  ambientGlowStrength?: number;
  progressTrackHeight?: number;
  headerChrome?: ThemeHeaderChrome;
  turnLayout?: ThemeTurnLayout;
  settingsLayout?: ThemeSettingsLayout;
  dialogLayout?: ThemeDialogLayout;
  light?: Partial<ThemeCraftModeColors>;
  dark?: Partial<ThemeCraftModeColors>;
}

export interface StylePackSummary {
  id: SurfaceStyleId;
  name: string;
  description: string;
  defaultThemeId: string;
  colorSystem?: StyleColorSystemMode;
  origin?: ThemePackOrigin;
  packId?: string;
  hasPreview?: boolean;
  author?: string;
  version?: string;
  order?: number;
  revision?: number;
}

export interface StylePackPackage extends StylePackSummary, ThemePresentation {
  colorSystem: StyleColorSystemMode;
  paletteMode: "accent" | "tonal" | "flat";
  origin: ThemePackOrigin;
  revision: number;
  craft: Omit<CraftTokens, "light" | "dark"> & {
    light?: Partial<ThemeCraftModeColors>;
    dark?: Partial<ThemeCraftModeColors>;
  };
  shape: ThemeShapeScale;
  state: ThemeStateTokens;
  elevation: ThemeElevationTokens;
  typography: ThemeTypographyTokens;
  layout: ThemeLayoutTokens;
  motion: ThemeMotionSystem;
}

export interface ColorSchemeSeedSpec {
  id: string;
  name: string;
  description: string;
  targetStyle: SurfaceStyleId | "default";
  family: string;
  seed: string;
  secondarySeed?: string;
  tertiarySeed?: string;
  chromaBoost?: number;
  overrides?: {
    light?: Partial<ThemeColorRoles>;
    dark?: Partial<ThemeColorRoles>;
  };
  origin?: ThemePackOrigin;
  packId?: string;
  hasPreview?: boolean;
  author?: string;
  version?: string;
  order?: number;
  revision?: number;
}

export interface MotionPreset {
  duration: number;
  easing: string;
  distance: number;
  scale: number;
  track?: "spatial" | "effect";
  standardEasing?: string;
}

export type ThemeColorRoleKey = (typeof THEME_COLOR_ROLE_KEYS)[number];
export type ThemeColorRoles = Record<ThemeColorRoleKey, string>;

export interface ThemeShapeScale {
  xs: string;
  sm: string;
  md: string;
  lg: string;
  xl: string;
  pillBtn: string;
  pressed: string;
  selected: string;
  full: string;
}

export interface ThemeStateTokens {
  hoverOpacity: number;
  focusOpacity: number;
  pressedOpacity: number;
  disabledOpacity: number;
}

export interface ThemeElevationTokens {
  cardLight: string;
  menu: string;
  dialog: string;
  darkAtmospherePercent: number;
}

export interface ThemeTypographyTokens {
  sans: string;
  display: string;
  mono: string;
  bodySizePx: number;
  headingWeight: number;
  displayWeight: number;
  labelWeight: number;
}

export interface ThemeLayoutTokens {
  contentWidthPx: number;
  sectionGapPx: number;
  gridGapPx: number;
  panelRadiusPx: number;
}

export interface ThemeMotionSystem {
  standardDurationScale: number;
  exitEasing: string;
  exitFastDuration: number;
  exitDefaultDuration: number;
  menuExitDistance: number;
  menuExitScale: number;
  panelExitScale: number;
  pageDuration: number;
  pageDistance: number;
  presets: Record<MotionPresetName, MotionPreset>;
}

export interface ThemeMotionSeedSpec {
  standardDurationScale?: number;
  exitEasing?: string;
  exitFastDuration?: number;
  exitDefaultDuration?: number;
  menuExitDistance?: number;
  menuExitScale?: number;
  panelExitScale?: number;
  pageDuration?: number;
  pageDistance?: number;
  presets?: Partial<Record<MotionPresetName, MotionPreset>>;
}

export interface ThemePackage extends ThemePresentation {
  id: string;
  name: string;
  description: string;
  seed: string;
  targetStyle: SurfaceStyleId;
  family: string;
  revision: number;
  builtin?: boolean;
  origin?: ThemePackOrigin;
  packId?: string;
  hasPreview?: boolean;
  universal?: boolean;
  author?: string;
  version?: string;
  palette: {
    light: ThemeColorRoles;
    dark: ThemeColorRoles;
  };
  preview: {
    light: readonly [string, string, string];
    dark: readonly [string, string, string];
  };
  craft: CraftTokens;
  shape: ThemeShapeScale;
  state: ThemeStateTokens;
  elevation: ThemeElevationTokens;
  typography: ThemeTypographyTokens;
  layout: ThemeLayoutTokens;
  motion: ThemeMotionSystem;
}

export const DEFAULT_STATE_TOKENS: ThemeStateTokens = {
  hoverOpacity: 0.08,
  focusOpacity: 0.1,
  pressedOpacity: 0.12,
  disabledOpacity: 0.38,
};

export const DEFAULT_TYPOGRAPHY_TOKENS: ThemeTypographyTokens = {
  sans: '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "HarmonyOS Sans", system-ui, -apple-system, sans-serif',
  display:
    '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "HarmonyOS Sans", system-ui, -apple-system, sans-serif',
  mono: '"JetBrains Mono", "Cascadia Code", "Consolas", "SFMono-Regular", "Menlo", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", ui-monospace, monospace',
  bodySizePx: 16,
  headingWeight: 600,
  displayWeight: 750,
  labelWeight: 600,
};

export const DEFAULT_LAYOUT_TOKENS: ThemeLayoutTokens = {
  contentWidthPx: 1120,
  sectionGapPx: 40,
  gridGapPx: 24,
  panelRadiusPx: 12,
};

export const PRODUCT_SHAPE_SCALE: ThemeShapeScale = {
  xs: "4px",
  sm: "4px",
  md: "6px",
  lg: "8px",
  xl: "8px",
  pillBtn: "4px",
  pressed: "4px",
  selected: "4px",
  full: "9999px",
};

export const PRODUCT_ELEVATION_TOKENS: ThemeElevationTokens = {
  cardLight: "none",
  menu: "0 8px 20px color-mix(in srgb, var(--sys-scrim) 14%, transparent), 0 0 1px color-mix(in srgb, var(--sys-scrim) 10%, transparent)",
  dialog: "0 24px 54px color-mix(in srgb, var(--sys-scrim) 22%, transparent), 0 0 1px color-mix(in srgb, var(--sys-scrim) 14%, transparent)",
  darkAtmospherePercent: 0,
};

export const PRODUCT_TYPOGRAPHY_TOKENS: ThemeTypographyTokens = {
  sans: '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
  display:
    '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Segoe UI Variable Display", "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
  mono: DEFAULT_TYPOGRAPHY_TOKENS.mono,
  bodySizePx: 15,
  headingWeight: 600,
  displayWeight: 600,
  labelWeight: 600,
};

export const PRODUCT_LAYOUT_TOKENS: ThemeLayoutTokens = {
  ...DEFAULT_LAYOUT_TOKENS,
  panelRadiusPx: 8,
};

const fluentFastDecel: MotionPreset = {
  duration: 167,
  easing: "cubic-bezier(0, 0, 0, 1)",
  standardEasing: "cubic-bezier(0, 0, 0, 1)",
  distance: 10,
  scale: 1,
  track: "spatial",
};

const fluentNormalDecel: MotionPreset = {
  duration: 250,
  easing: "cubic-bezier(0, 0, 0, 1)",
  standardEasing: "cubic-bezier(0, 0, 0, 1)",
  distance: 14,
  scale: 1,
  track: "spatial",
};

export const PRODUCT_MOTION_SYSTEM: ThemeMotionSystem = {
  standardDurationScale: 0.85,
  exitEasing: "cubic-bezier(1, 0, 1, 1)",
  exitFastDuration: 83,
  exitDefaultDuration: 100,
  menuExitDistance: 0,
  menuExitScale: 1,
  panelExitScale: 1,
  pageDuration: 250,
  pageDistance: 14,
  presets: {
    spatialFast: fluentFastDecel,
    spatialDefault: fluentNormalDecel,
    spatialSlow: { ...fluentNormalDecel, duration: 333, distance: 18 },
    effectFast: {
      duration: 83,
      easing: "cubic-bezier(0, 0, 0, 1)",
      distance: 0,
      scale: 1,
      track: "effect",
    },
    effectDefault: {
      duration: 167,
      easing: "cubic-bezier(0, 0, 0, 1)",
      distance: 0,
      scale: 1,
      track: "effect",
    },
    effectSlow: {
      duration: 250,
      easing: "cubic-bezier(0, 0, 0, 1)",
      distance: 0,
      scale: 1,
      track: "effect",
    },
    menu: { ...fluentFastDecel, distance: 10, scale: 1 },
    panel: { ...fluentFastDecel, distance: 0, scale: 1.03 },
    feedback: {
      duration: 167,
      easing: "cubic-bezier(0, 0, 0, 1)",
      distance: 0,
      scale: 1,
      track: "effect",
    },
  },
};

export function toneHex(palette: TonalPalette, tone: number): string {
  return hexFromArgb(palette.tone(tone)).toUpperCase();
}

export function deriveTonalCraftColors(
  light: ThemeColorRoles,
  dark: ThemeColorRoles,
): { light: ThemeCraftModeColors; dark: ThemeCraftModeColors } {
  return {
    light: {
      surfaceStroke: light["outline-variant"],
      cardBorder: light["outline-variant"],
      cardHoverBorder: light.outline,
      cardSelectedBorder: light.primary,
      controlBorder: light["outline-variant"],
      controlBottomStroke: light["outline-variant"],
      elevationHighlight: light["surface-container-lowest"],
      inputFill: light["surface-container-lowest"],
      menuSurface: light["surface-container-low"],
      headerSurface: light.surface,
    },
    dark: {
      surfaceStroke: dark["outline-variant"],
      cardBorder: dark["outline-variant"],
      cardHoverBorder: dark.outline,
      cardSelectedBorder: dark.primary,
      controlBorder: dark["outline-variant"],
      controlBottomStroke: dark["outline-variant"],
      elevationHighlight: dark["surface-bright"],
      inputFill: dark["surface-container"],
      menuSurface: dark["surface-container-low"],
      headerSurface: dark.surface,
    },
  };
}

export function deriveAccentCraftColors(
  accentNeutral: TonalPalette,
  light: ThemeColorRoles,
  dark: ThemeColorRoles,
): { light: ThemeCraftModeColors; dark: ThemeCraftModeColors } {
  return {
    light: {
      surfaceStroke: toneHex(accentNeutral, 90),
      cardBorder: toneHex(accentNeutral, 89),
      cardHoverBorder: toneHex(accentNeutral, 80),
      cardSelectedBorder: light.primary,
      controlBorder: toneHex(accentNeutral, 86),
      controlBottomStroke: toneHex(accentNeutral, 62),
      elevationHighlight: "#FFFFFF",
      inputFill: "#FFFFFF",
      menuSurface: "#FFFFFF",
      headerSurface: light.surface,
    },
    dark: {
      surfaceStroke: toneHex(accentNeutral, 24),
      cardBorder: toneHex(accentNeutral, 25),
      cardHoverBorder: toneHex(accentNeutral, 35),
      cardSelectedBorder: dark.primary,
      controlBorder: toneHex(accentNeutral, 30),
      controlBottomStroke: toneHex(accentNeutral, 54),
      elevationHighlight: toneHex(accentNeutral, 32),
      inputFill: toneHex(accentNeutral, 16),
      menuSurface: toneHex(accentNeutral, 19),
      headerSurface: dark.surface,
    },
  };
}

export const PRODUCT_STYLE_DEFAULTS = {
  craft: {
    navChrome: "rail-compact" as ThemeNavChrome,
    borderWidth: 1,
    controlRadius: 4,
    searchRadius: 9999,
    flyoutRadius: 8,
    backdropBlur: 24,
    cardOpacity: 74,
    specularRimStrength: 12,
    ambientGlowStrength: 6,
    progressTrackHeight: 1,
    headerChrome: "seamless" as ThemeHeaderChrome,
    turnLayout: "bubble-stream" as ThemeTurnLayout,
    settingsLayout: "grouped" as ThemeSettingsLayout,
    dialogLayout: "command-bar" as ThemeDialogLayout,
  },
  shape: PRODUCT_SHAPE_SCALE,
  state: DEFAULT_STATE_TOKENS,
  elevation: PRODUCT_ELEVATION_TOKENS,
  typography: PRODUCT_TYPOGRAPHY_TOKENS,
  layout: PRODUCT_LAYOUT_TOKENS,
  motion: PRODUCT_MOTION_SYSTEM,
};
