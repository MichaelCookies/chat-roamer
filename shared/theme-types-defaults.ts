import type { ThemePresentation } from "./theme-ui";
import {
  TonalPalette,
  hexFromArgb,
} from "@material/material-color-utilities";
import {
  ALL_DECLARED_CSS_VARS,
  CRAFT_COLOR_CSS_KEY,
  MD3_COLOR_ROLE_KEYS,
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
  MD3_COLOR_ROLE_KEYS,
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

export type ThemeSurfaceMaterial = "mica" | "tonal" | "flat" | "immersive";
export type ThemeControlChrome = "fluent" | "md3";
export type ThemeNavChrome = "rail-compact" | "rail-pill";
export type ThemeHeaderChrome = "elevated" | "seamless";
export type ThemeTurnLayout = "cards" | "bubble-stream";
export type ThemeSettingsLayout = "separated" | "grouped";
export type ThemeDialogLayout = "command-bar" | "choice-confirm";
export type ThemeFocusRingStyle = "md3-outline" | "fluent-dual-ring";
export type ThemePackOrigin = "fallback" | "bundled" | "user";
export type StyleColorSystemMode = "default" | "custom" | "fluent" | "tonal" | "flat";

export interface CraftTokens {
  surfaceStyle: SurfaceStyleId;
  surfaceMaterial: ThemeSurfaceMaterial;
  controlChrome: ThemeControlChrome;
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
  focusRingStyle: ThemeFocusRingStyle;
  light: ThemeCraftModeColors;
  dark: ThemeCraftModeColors;
}

export interface CraftSeedSpec {
  surfaceStyle?: SurfaceStyleId;
  surfaceMaterial?: ThemeSurfaceMaterial;
  controlChrome?: ThemeControlChrome;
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
  focusRingStyle?: ThemeFocusRingStyle;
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
  origin: ThemePackOrigin;
  revision: number;
  craft: Omit<CraftTokens, "light" | "dark"> & {
    light?: Partial<ThemeCraftModeColors>;
    dark?: Partial<ThemeCraftModeColors>;
  };
  shape: Md3ShapeScale;
  state: Md3StateTokens;
  elevation: Md3ElevationTokens;
  typography: Md3TypographyTokens;
  layout: Md3LayoutTokens;
  motion: Md3MotionSystem;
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
    light?: Partial<Md3ColorRoles>;
    dark?: Partial<Md3ColorRoles>;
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

export type Md3ColorRoleKey = (typeof MD3_COLOR_ROLE_KEYS)[number];
export type Md3ColorRoles = Record<Md3ColorRoleKey, string>;

export interface Md3ShapeScale {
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

export interface Md3StateTokens {
  hoverOpacity: number;
  focusOpacity: number;
  pressedOpacity: number;
  disabledOpacity: number;
}

export interface Md3ElevationTokens {
  cardLight: string;
  menu: string;
  dialog: string;
  darkAtmospherePercent: number;
}

export interface Md3TypographyTokens {
  sans: string;
  display: string;
  mono: string;
  bodySizePx: number;
  headingWeight: number;
  displayWeight: number;
  labelWeight: number;
}

export interface Md3LayoutTokens {
  contentWidthPx: number;
  sectionGapPx: number;
  gridGapPx: number;
  panelRadiusPx: number;
}

export interface Md3MotionSystem {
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

export interface Md3MotionSeedSpec {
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

export interface Md3eThemeSeedSpec {
  id: string;
  name: string;
  description: string;
  seed: string;
  secondarySeed?: string;
  tertiarySeed?: string;
  chromaBoost?: number;
  targetStyle?: SurfaceStyleId;
  family?: string;
  author?: string;
  version?: string;
  revision?: number;
  builtin?: boolean;
  origin?: ThemePackOrigin;
  packId?: string;
  hasPreview?: boolean;
  universal?: boolean;
  overrides?: {
    light?: Partial<Md3ColorRoles>;
    dark?: Partial<Md3ColorRoles>;
  };
  craft?: CraftSeedSpec;
  shape?: Partial<Md3ShapeScale>;
  state?: Partial<Md3StateTokens>;
  elevation?: Partial<Md3ElevationTokens>;
  typography?: Partial<Md3TypographyTokens>;
  layout?: Partial<Md3LayoutTokens>;
  motion?: Md3MotionSeedSpec;
}

export interface Md3eThemePackage extends ThemePresentation {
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
    light: Md3ColorRoles;
    dark: Md3ColorRoles;
  };
  preview: {
    light: readonly [string, string, string];
    dark: readonly [string, string, string];
  };
  craft: CraftTokens;
  shape: Md3ShapeScale;
  state: Md3StateTokens;
  elevation: Md3ElevationTokens;
  typography: Md3TypographyTokens;
  layout: Md3LayoutTokens;
  motion: Md3MotionSystem;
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

export const DEFAULT_SHAPE_SCALE: Md3ShapeScale = {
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

export const DEFAULT_STATE_TOKENS: Md3StateTokens = {
  hoverOpacity: 0.08,
  focusOpacity: 0.1,
  pressedOpacity: 0.12,
  disabledOpacity: 0.38,
};

export const DEFAULT_ELEVATION_TOKENS: Md3ElevationTokens = {
  cardLight: "0 1px 2px color-mix(in srgb, var(--m3-scrim) 4%, transparent)",
  menu: "0 8px 24px color-mix(in srgb, var(--m3-scrim) 22%, transparent)",
  dialog: "0 16px 40px color-mix(in srgb, var(--m3-scrim) 28%, transparent)",
  darkAtmospherePercent: 22,
};

export const DEFAULT_TYPOGRAPHY_TOKENS: Md3TypographyTokens = {
  sans: '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "HarmonyOS Sans", system-ui, -apple-system, sans-serif',
  display:
    '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "HarmonyOS Sans", system-ui, -apple-system, sans-serif',
  mono: '"JetBrains Mono", "Cascadia Code", "Consolas", "SFMono-Regular", "Menlo", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", ui-monospace, monospace',
  bodySizePx: 16,
  headingWeight: 600,
  displayWeight: 750,
  labelWeight: 600,
};

export const DEFAULT_LAYOUT_TOKENS: Md3LayoutTokens = {
  contentWidthPx: 1120,
  sectionGapPx: 40,
  gridGapPx: 24,
  panelRadiusPx: 12,
};

export const DEFAULT_MOTION_SYSTEM: Md3MotionSystem = {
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

export const FLUENT2_SHAPE_SCALE: Md3ShapeScale = {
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

export const FLUENT2_ELEVATION_TOKENS: Md3ElevationTokens = {
  cardLight: "none",
  menu: "0 8px 20px color-mix(in srgb, var(--m3-scrim) 14%, transparent), 0 0 1px color-mix(in srgb, var(--m3-scrim) 10%, transparent)",
  dialog: "0 24px 54px color-mix(in srgb, var(--m3-scrim) 22%, transparent), 0 0 1px color-mix(in srgb, var(--m3-scrim) 14%, transparent)",
  darkAtmospherePercent: 0,
};

export const FLUENT2_TYPOGRAPHY_TOKENS: Md3TypographyTokens = {
  sans: '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
  display:
    '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Segoe UI Variable Display", "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
  mono: DEFAULT_TYPOGRAPHY_TOKENS.mono,
  bodySizePx: 15,
  headingWeight: 600,
  displayWeight: 600,
  labelWeight: 600,
};

export const FLUENT2_LAYOUT_TOKENS: Md3LayoutTokens = {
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

export const FLUENT2_MOTION_SYSTEM: Md3MotionSystem = {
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

export function deriveMd3eCraftColors(
  light: Md3ColorRoles,
  dark: Md3ColorRoles,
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

export function deriveFluent2CraftColors(
  micaNeutral: TonalPalette,
  light: Md3ColorRoles,
  dark: Md3ColorRoles,
): { light: ThemeCraftModeColors; dark: ThemeCraftModeColors } {
  return {
    light: {
      surfaceStroke: toneHex(micaNeutral, 90),
      cardBorder: toneHex(micaNeutral, 89),
      cardHoverBorder: toneHex(micaNeutral, 80),
      cardSelectedBorder: light.primary,
      controlBorder: toneHex(micaNeutral, 86),
      controlBottomStroke: toneHex(micaNeutral, 62),
      elevationHighlight: "#FFFFFF",
      inputFill: "#FFFFFF",
      menuSurface: "#FFFFFF",
      headerSurface: light.surface,
    },
    dark: {
      surfaceStroke: toneHex(micaNeutral, 24),
      cardBorder: toneHex(micaNeutral, 25),
      cardHoverBorder: toneHex(micaNeutral, 35),
      cardSelectedBorder: dark.primary,
      controlBorder: toneHex(micaNeutral, 30),
      controlBottomStroke: toneHex(micaNeutral, 54),
      elevationHighlight: toneHex(micaNeutral, 32),
      inputFill: toneHex(micaNeutral, 16),
      menuSurface: toneHex(micaNeutral, 19),
      headerSurface: dark.surface,
    },
  };
}

const TONAL_STYLE_DEFAULTS = {
  craft: {
    surfaceMaterial: "tonal" as ThemeSurfaceMaterial,
    controlChrome: "md3" as ThemeControlChrome,
    navChrome: "rail-pill" as ThemeNavChrome,
    borderWidth: 0,
    controlRadius: 9999,
    searchRadius: 9999,
    flyoutRadius: 20,
    backdropBlur: 0,
    cardOpacity: 100,
    specularRimStrength: 0,
    ambientGlowStrength: 0,
    progressTrackHeight: 10,
    headerChrome: "elevated" as ThemeHeaderChrome,
    turnLayout: "cards" as ThemeTurnLayout,
    settingsLayout: "separated" as ThemeSettingsLayout,
    dialogLayout: "command-bar" as ThemeDialogLayout,
    focusRingStyle: "md3-outline" as ThemeFocusRingStyle,
  },
  shape: DEFAULT_SHAPE_SCALE,
  state: DEFAULT_STATE_TOKENS,
  elevation: DEFAULT_ELEVATION_TOKENS,
  typography: DEFAULT_TYPOGRAPHY_TOKENS,
  layout: DEFAULT_LAYOUT_TOKENS,
  motion: DEFAULT_MOTION_SYSTEM,
};
const FLUENT_STYLE_DEFAULTS = {
  craft: {
    surfaceMaterial: "mica" as ThemeSurfaceMaterial,
    controlChrome: "fluent" as ThemeControlChrome,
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
    focusRingStyle: "fluent-dual-ring" as ThemeFocusRingStyle,
  },
  shape: FLUENT2_SHAPE_SCALE,
  state: DEFAULT_STATE_TOKENS,
  elevation: FLUENT2_ELEVATION_TOKENS,
  typography: FLUENT2_TYPOGRAPHY_TOKENS,
  layout: FLUENT2_LAYOUT_TOKENS,
  motion: FLUENT2_MOTION_SYSTEM,
};
const STYLE_DEFAULTS_BY_SYSTEM: Record<StyleColorSystemMode, typeof FLUENT_STYLE_DEFAULTS> = {
  default: FLUENT_STYLE_DEFAULTS,
  custom: FLUENT_STYLE_DEFAULTS,
  fluent: FLUENT_STYLE_DEFAULTS,
  flat: FLUENT_STYLE_DEFAULTS,
  tonal: TONAL_STYLE_DEFAULTS,
};

export function styleDefaults(styleId: SurfaceStyleId, system: StyleColorSystemMode = "fluent") {
  const preset = STYLE_DEFAULTS_BY_SYSTEM[system] ?? FLUENT_STYLE_DEFAULTS;
  return {
    ...preset,
    craft: { ...preset.craft, surfaceStyle: styleId },
  };
}
