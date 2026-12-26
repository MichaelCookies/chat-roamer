import {
  Hct,
  TonalPalette,
  argbFromHex,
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
export type StyleColorSystemMode = "default" | "custom";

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

export interface StylePackPackage extends StylePackSummary {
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

export interface Md3eThemePackage {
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

export function styleDefaults(
  styleId: SurfaceStyleId,
  controlChrome?: ThemeControlChrome,
) {
  if (
    controlChrome === "md3" ||
    styleId === "material-you" ||
    styleId === "md3e"
  ) {
    return {
      craft: {
        surfaceStyle: styleId,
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
        dialogLayout: "choice-confirm" as ThemeDialogLayout,
        focusRingStyle: "md3-outline" as ThemeFocusRingStyle,
      },
      shape: DEFAULT_SHAPE_SCALE,
      state: DEFAULT_STATE_TOKENS,
      elevation: DEFAULT_ELEVATION_TOKENS,
      typography: DEFAULT_TYPOGRAPHY_TOKENS,
      layout: DEFAULT_LAYOUT_TOKENS,
      motion: DEFAULT_MOTION_SYSTEM,
    };
  }
  return {
    craft: {
      surfaceStyle: styleId,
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
}

function toneHex(palette: TonalPalette, tone: number): string {
  return hexFromArgb(palette.tone(tone)).toUpperCase();
}

function createSemanticPalettes() {
  return {
    error: TonalPalette.fromHueAndChroma(25, 84),
    success: TonalPalette.fromHueAndChroma(145, 52),
    warning: TonalPalette.fromHueAndChroma(72, 64),
  };
}

export function generateHctPalettes(spec: {
  seed: string;
  secondarySeed?: string;
  tertiarySeed?: string;
  chromaBoost?: number;
}): { light: Md3ColorRoles; dark: Md3ColorRoles } {
  const seedHct = Hct.fromInt(argbFromHex(spec.seed));
  const boost = spec.chromaBoost ?? 1;

  const primary = TonalPalette.fromHueAndChroma(
    seedHct.hue,
    Math.max(36, seedHct.chroma * boost),
  );
  const secondary = spec.secondarySeed
    ? (() => {
        const s = Hct.fromInt(argbFromHex(spec.secondarySeed));
        return TonalPalette.fromHueAndChroma(s.hue, Math.max(18, s.chroma));
      })()
    : TonalPalette.fromHueAndChroma(seedHct.hue, 18);

  const tertiary = spec.tertiarySeed
    ? (() => {
        const t = Hct.fromInt(argbFromHex(spec.tertiarySeed));
        return TonalPalette.fromHueAndChroma(t.hue, Math.max(26, t.chroma));
      })()
    : TonalPalette.fromHueAndChroma((seedHct.hue + 60) % 360, 28);

  const neutral = TonalPalette.fromHueAndChroma(seedHct.hue, 5);
  const neutralVariant = TonalPalette.fromHueAndChroma(seedHct.hue, 9);
  const semantic = createSemanticPalettes();

  const light: Md3ColorRoles = {
    primary: toneHex(primary, 40),
    "on-primary": toneHex(primary, 100),
    "primary-container": toneHex(primary, 90),
    "on-primary-container": toneHex(primary, 10),
    "primary-fixed": toneHex(primary, 90),
    "primary-fixed-dim": toneHex(primary, 80),
    "on-primary-fixed": toneHex(primary, 10),
    "on-primary-fixed-variant": toneHex(primary, 30),
    secondary: toneHex(secondary, 40),
    "on-secondary": toneHex(secondary, 100),
    "secondary-container": toneHex(secondary, 90),
    "on-secondary-container": toneHex(secondary, 10),
    "secondary-fixed": toneHex(secondary, 90),
    "secondary-fixed-dim": toneHex(secondary, 80),
    "on-secondary-fixed": toneHex(secondary, 10),
    "on-secondary-fixed-variant": toneHex(secondary, 30),
    tertiary: toneHex(tertiary, 40),
    "on-tertiary": toneHex(tertiary, 100),
    "tertiary-container": toneHex(tertiary, 90),
    "on-tertiary-container": toneHex(tertiary, 10),
    "tertiary-fixed": toneHex(tertiary, 90),
    "tertiary-fixed-dim": toneHex(tertiary, 80),
    "on-tertiary-fixed": toneHex(tertiary, 10),
    "on-tertiary-fixed-variant": toneHex(tertiary, 30),
    background: toneHex(neutral, 96),
    "on-background": toneHex(neutral, 10),
    surface: toneHex(neutral, 96),
    "surface-dim": toneHex(neutral, 87),
    "surface-bright": toneHex(neutral, 98),
    "surface-container-lowest": "#FFFFFF",
    "surface-container-low": toneHex(neutral, 98),
    "surface-container": toneHex(neutral, 93),
    "surface-container-high": toneHex(neutral, 90),
    "surface-container-highest": toneHex(neutral, 86),
    "on-surface": toneHex(neutral, 10),
    "on-surface-variant": toneHex(neutralVariant, 30),
    outline: toneHex(neutralVariant, 48),
    "outline-variant": toneHex(neutralVariant, 83),
    "inverse-surface": toneHex(neutral, 20),
    "inverse-on-surface": toneHex(neutral, 95),
    "inverse-primary": toneHex(primary, 80),
    scrim: "#000000",
    error: toneHex(semantic.error, 40),
    "on-error": toneHex(semantic.error, 100),
    "error-container": toneHex(semantic.error, 90),
    "on-error-container": toneHex(semantic.error, 10),
    warning: toneHex(semantic.warning, 40),
    success: toneHex(semantic.success, 40),
    info: toneHex(secondary, 40),
  };

  const dark: Md3ColorRoles = {
    primary: toneHex(primary, 80),
    "on-primary": toneHex(primary, 20),
    "primary-container": toneHex(primary, 30),
    "on-primary-container": toneHex(primary, 90),
    "primary-fixed": toneHex(primary, 90),
    "primary-fixed-dim": toneHex(primary, 80),
    "on-primary-fixed": toneHex(primary, 10),
    "on-primary-fixed-variant": toneHex(primary, 30),
    secondary: toneHex(secondary, 80),
    "on-secondary": toneHex(secondary, 20),
    "secondary-container": toneHex(secondary, 30),
    "on-secondary-container": toneHex(secondary, 90),
    "secondary-fixed": toneHex(secondary, 90),
    "secondary-fixed-dim": toneHex(secondary, 80),
    "on-secondary-fixed": toneHex(secondary, 10),
    "on-secondary-fixed-variant": toneHex(secondary, 30),
    tertiary: toneHex(tertiary, 80),
    "on-tertiary": toneHex(tertiary, 20),
    "tertiary-container": toneHex(tertiary, 30),
    "on-tertiary-container": toneHex(tertiary, 90),
    "tertiary-fixed": toneHex(tertiary, 90),
    "tertiary-fixed-dim": toneHex(tertiary, 80),
    "on-tertiary-fixed": toneHex(tertiary, 10),
    "on-tertiary-fixed-variant": toneHex(tertiary, 30),
    background: toneHex(neutral, 6),
    "on-background": toneHex(neutral, 90),
    surface: toneHex(neutral, 6),
    "surface-dim": toneHex(neutral, 6),
    "surface-bright": toneHex(neutral, 24),
    "surface-container-lowest": toneHex(neutral, 4),
    "surface-container-low": toneHex(neutral, 10),
    "surface-container": toneHex(neutral, 12),
    "surface-container-high": toneHex(neutral, 17),
    "surface-container-highest": toneHex(neutral, 22),
    "on-surface": toneHex(neutral, 90),
    "on-surface-variant": toneHex(neutralVariant, 80),
    outline: toneHex(neutralVariant, 60),
    "outline-variant": toneHex(neutralVariant, 30),
    "inverse-surface": toneHex(neutral, 90),
    "inverse-on-surface": toneHex(neutral, 20),
    "inverse-primary": toneHex(primary, 40),
    scrim: "#000000",
    error: toneHex(semantic.error, 80),
    "on-error": toneHex(semantic.error, 20),
    "error-container": toneHex(semantic.error, 30),
    "on-error-container": toneHex(semantic.error, 90),
    warning: toneHex(semantic.warning, 80),
    success: toneHex(semantic.success, 80),
    info: toneHex(secondary, 80),
  };

  return { light, dark };
}

export function generateFluentPalettes(spec: {
  seed: string;
  secondarySeed?: string;
  tertiarySeed?: string;
  chromaBoost?: number;
}): {
  light: Md3ColorRoles;
  dark: Md3ColorRoles;
  micaNeutral: TonalPalette;
} {
  const seedHct = Hct.fromInt(argbFromHex(spec.seed));
  const boost = spec.chromaBoost ?? 1;

  const accent = TonalPalette.fromHueAndChroma(
    seedHct.hue,
    Math.max(40, seedHct.chroma * boost),
  );
  const secondary = spec.secondarySeed
    ? (() => {
        const s = Hct.fromInt(argbFromHex(spec.secondarySeed));
        return TonalPalette.fromHueAndChroma(s.hue, Math.max(16, s.chroma));
      })()
    : TonalPalette.fromHueAndChroma(seedHct.hue, 16);
  const tertiary = spec.tertiarySeed
    ? (() => {
        const t = Hct.fromInt(argbFromHex(spec.tertiarySeed));
        return TonalPalette.fromHueAndChroma(t.hue, Math.max(24, t.chroma));
      })()
    : TonalPalette.fromHueAndChroma((seedHct.hue + 60) % 360, 26);

  // Windows 11 原生 Mica 底板：采样种子色相保留温润壁纸微染色（浅色 chroma = 7 / tone = 95，深色 chroma = 4 / tone = 12）
  const micaLightCanvas = TonalPalette.fromHueAndChroma(seedHct.hue, 7);
  const micaDarkCanvas = TonalPalette.fromHueAndChroma(seedHct.hue, 4);
  const micaNeutral = TonalPalette.fromHueAndChroma(seedHct.hue, 3);
  const semantic = createSemanticPalettes();

  const light: Md3ColorRoles = {
    primary: toneHex(accent, 42),
    "on-primary": "#FFFFFF",
    "primary-container": toneHex(accent, 92),
    "on-primary-container": toneHex(accent, 14),
    "primary-fixed": toneHex(accent, 92),
    "primary-fixed-dim": toneHex(accent, 82),
    "on-primary-fixed": toneHex(accent, 14),
    "on-primary-fixed-variant": toneHex(accent, 32),
    secondary: toneHex(secondary, 42),
    "on-secondary": "#FFFFFF",
    "secondary-container": toneHex(secondary, 93),
    "on-secondary-container": toneHex(secondary, 14),
    "secondary-fixed": toneHex(secondary, 92),
    "secondary-fixed-dim": toneHex(secondary, 82),
    "on-secondary-fixed": toneHex(secondary, 14),
    "on-secondary-fixed-variant": toneHex(secondary, 32),
    tertiary: toneHex(tertiary, 42),
    "on-tertiary": "#FFFFFF",
    "tertiary-container": toneHex(tertiary, 92),
    "on-tertiary-container": toneHex(tertiary, 14),
    "tertiary-fixed": toneHex(tertiary, 92),
    "tertiary-fixed-dim": toneHex(tertiary, 82),
    "on-tertiary-fixed": toneHex(tertiary, 14),
    "on-tertiary-fixed-variant": toneHex(tertiary, 32),
    background: toneHex(micaLightCanvas, 95),
    "on-background": toneHex(micaNeutral, 10),
    surface: toneHex(micaLightCanvas, 95),
    "surface-dim": toneHex(micaLightCanvas, 90),
    "surface-bright": "#FFFFFF",
    "surface-container-lowest": "#FFFFFF",
    "surface-container-low": toneHex(micaNeutral, 98),
    "surface-container": toneHex(micaLightCanvas, 92),
    "surface-container-high": toneHex(micaLightCanvas, 89),
    "surface-container-highest": toneHex(micaLightCanvas, 86),
    "on-surface": toneHex(micaNeutral, 10),
    "on-surface-variant": toneHex(micaNeutral, 38),
    outline: toneHex(micaNeutral, 56),
    "outline-variant": toneHex(micaNeutral, 88),
    "inverse-surface": toneHex(micaNeutral, 20),
    "inverse-on-surface": toneHex(micaNeutral, 96),
    "inverse-primary": toneHex(accent, 74),
    scrim: "#000000",
    error: toneHex(semantic.error, 40),
    "on-error": "#FFFFFF",
    "error-container": toneHex(semantic.error, 92),
    "on-error-container": toneHex(semantic.error, 12),
    warning: toneHex(semantic.warning, 40),
    success: toneHex(semantic.success, 40),
    info: toneHex(secondary, 42),
  };

  const dark: Md3ColorRoles = {
    primary: toneHex(accent, 74),
    "on-primary": toneHex(accent, 10),
    "primary-container": toneHex(accent, 26),
    "on-primary-container": toneHex(accent, 92),
    "primary-fixed": toneHex(accent, 92),
    "primary-fixed-dim": toneHex(accent, 82),
    "on-primary-fixed": toneHex(accent, 14),
    "on-primary-fixed-variant": toneHex(accent, 32),
    secondary: toneHex(secondary, 76),
    "on-secondary": toneHex(secondary, 10),
    "secondary-container": toneHex(secondary, 26),
    "on-secondary-container": toneHex(secondary, 92),
    "secondary-fixed": toneHex(secondary, 92),
    "secondary-fixed-dim": toneHex(secondary, 82),
    "on-secondary-fixed": toneHex(secondary, 14),
    "on-secondary-fixed-variant": toneHex(secondary, 32),
    tertiary: toneHex(tertiary, 76),
    "on-tertiary": toneHex(tertiary, 10),
    "tertiary-container": toneHex(tertiary, 26),
    "on-tertiary-container": toneHex(tertiary, 92),
    "tertiary-fixed": toneHex(tertiary, 92),
    "tertiary-fixed-dim": toneHex(tertiary, 82),
    "on-tertiary-fixed": toneHex(tertiary, 14),
    "on-tertiary-fixed-variant": toneHex(tertiary, 32),
    background: toneHex(micaDarkCanvas, 12),
    "on-background": toneHex(micaNeutral, 96),
    surface: toneHex(micaDarkCanvas, 12),
    "surface-dim": toneHex(micaDarkCanvas, 9),
    "surface-bright": toneHex(micaDarkCanvas, 26),
    "surface-container-lowest": toneHex(micaDarkCanvas, 18),
    "surface-container-low": toneHex(micaDarkCanvas, 16),
    "surface-container": toneHex(micaDarkCanvas, 21),
    "surface-container-high": toneHex(micaDarkCanvas, 24),
    "surface-container-highest": toneHex(micaDarkCanvas, 28),
    "on-surface": toneHex(micaNeutral, 96),
    "on-surface-variant": toneHex(micaNeutral, 76),
    outline: toneHex(micaNeutral, 50),
    "outline-variant": toneHex(micaDarkCanvas, 24),
    "inverse-surface": toneHex(micaNeutral, 92),
    "inverse-on-surface": toneHex(micaNeutral, 14),
    "inverse-primary": toneHex(accent, 42),
    scrim: "#000000",
    error: toneHex(semantic.error, 76),
    "on-error": toneHex(semantic.error, 12),
    "error-container": toneHex(semantic.error, 26),
    "on-error-container": toneHex(semantic.error, 92),
    warning: toneHex(semantic.warning, 78),
    success: toneHex(semantic.success, 76),
    info: toneHex(secondary, 76),
  };

  return { light, dark, micaNeutral };
}

export function generateFlatPalettes(spec: {
  seed: string;
  secondarySeed?: string;
  tertiarySeed?: string;
  chromaBoost?: number;
}): {
  light: Md3ColorRoles;
  dark: Md3ColorRoles;
  flatNeutral: TonalPalette;
} {
  const base = generateFluentPalettes(spec);
  const seedHct = Hct.fromInt(argbFromHex(spec.seed));
  const flatNeutral = TonalPalette.fromHueAndChroma(seedHct.hue, 1.5);
  const light: Md3ColorRoles = {
    ...base.light,
    background: toneHex(flatNeutral, 97),
    surface: toneHex(flatNeutral, 97),
    "surface-dim": toneHex(flatNeutral, 92),
    "surface-bright": "#FFFFFF",
    "surface-container-lowest": "#FFFFFF",
    "surface-container-low": toneHex(flatNeutral, 99),
    "surface-container": toneHex(flatNeutral, 94),
    "surface-container-high": toneHex(flatNeutral, 91),
    "surface-container-highest": toneHex(flatNeutral, 88),
    "on-background": toneHex(flatNeutral, 8),
    "on-surface": toneHex(flatNeutral, 8),
    "on-surface-variant": toneHex(flatNeutral, 34),
    outline: toneHex(flatNeutral, 52),
    "outline-variant": toneHex(flatNeutral, 84),
  };
  const dark: Md3ColorRoles = {
    ...base.dark,
    background: toneHex(flatNeutral, 9),
    surface: toneHex(flatNeutral, 9),
    "surface-dim": toneHex(flatNeutral, 7),
    "surface-bright": toneHex(flatNeutral, 22),
    "surface-container-lowest": toneHex(flatNeutral, 13),
    "surface-container-low": toneHex(flatNeutral, 12),
    "surface-container": toneHex(flatNeutral, 16),
    "surface-container-high": toneHex(flatNeutral, 20),
    "surface-container-highest": toneHex(flatNeutral, 24),
    "on-background": toneHex(flatNeutral, 96),
    "on-surface": toneHex(flatNeutral, 96),
    "on-surface-variant": toneHex(flatNeutral, 76),
    outline: toneHex(flatNeutral, 48),
    "outline-variant": toneHex(flatNeutral, 24),
  };
  return { light, dark, flatNeutral };
}

function mergeMotionSystem(
  base: Md3MotionSystem,
  override?: Md3MotionSeedSpec,
): Md3MotionSystem {
  return {
    standardDurationScale:
      override?.standardDurationScale ?? base.standardDurationScale,
    exitEasing: override?.exitEasing ?? base.exitEasing,
    exitFastDuration: override?.exitFastDuration ?? base.exitFastDuration,
    exitDefaultDuration:
      override?.exitDefaultDuration ?? base.exitDefaultDuration,
    menuExitDistance: override?.menuExitDistance ?? base.menuExitDistance,
    menuExitScale: override?.menuExitScale ?? base.menuExitScale,
    panelExitScale: override?.panelExitScale ?? base.panelExitScale,
    pageDuration: override?.pageDuration ?? base.pageDuration,
    pageDistance: override?.pageDistance ?? base.pageDistance,
    presets: { ...base.presets, ...(override?.presets ?? {}) },
  };
}

function mergeCraftTokens(
  defaults: ReturnType<typeof styleDefaults>["craft"],
  derivedColors: { light: ThemeCraftModeColors; dark: ThemeCraftModeColors },
  override: CraftSeedSpec | undefined,
  surfaceStyle: SurfaceStyleId,
): CraftTokens {
  const resolvedMaterial = override?.surfaceMaterial ?? defaults.surfaceMaterial;
  const resolvedChrome = override?.controlChrome ?? defaults.controlChrome;
  const defaultSpecular =
    resolvedMaterial === "immersive" ? 28 : resolvedMaterial === "mica" ? 12 : 0;
  const defaultAmbient =
    resolvedMaterial === "immersive" ? 22 : resolvedMaterial === "mica" ? 6 : 0;
  return {
    surfaceStyle,
    surfaceMaterial: resolvedMaterial,
    controlChrome: resolvedChrome,
    navChrome:
      override?.navChrome ??
      (resolvedChrome === "md3" ? "rail-pill" : "rail-compact"),
    borderWidth: override?.borderWidth ?? defaults.borderWidth,
    controlRadius: override?.controlRadius ?? defaults.controlRadius,
    searchRadius: override?.searchRadius ?? defaults.searchRadius,
    flyoutRadius: override?.flyoutRadius ?? defaults.flyoutRadius,
    backdropBlur: override?.backdropBlur ?? defaults.backdropBlur,
    cardOpacity: override?.cardOpacity ?? defaults.cardOpacity,
    specularRimStrength: override?.specularRimStrength ?? defaultSpecular,
    ambientGlowStrength: override?.ambientGlowStrength ?? defaultAmbient,
    progressTrackHeight:
      override?.progressTrackHeight ?? defaults.progressTrackHeight,
    headerChrome: override?.headerChrome ?? defaults.headerChrome,
    turnLayout: override?.turnLayout ?? defaults.turnLayout,
    settingsLayout: override?.settingsLayout ?? defaults.settingsLayout,
    dialogLayout: override?.dialogLayout ?? defaults.dialogLayout,
    focusRingStyle: override?.focusRingStyle ?? defaults.focusRingStyle,
    light: { ...derivedColors.light, ...(override?.light ?? {}) },
    dark: { ...derivedColors.dark, ...(override?.dark ?? {}) },
  };
}

export function createStylePackTemplate(
  styleId: SurfaceStyleId,
  meta?: Partial<Pick<StylePackPackage, "name" | "description" | "defaultThemeId" | "colorSystem" | "origin" | "packId" | "hasPreview" | "author" | "version" | "order" | "revision">> & {
    craft?: CraftSeedSpec;
    shape?: Partial<Md3ShapeScale>;
    state?: Partial<Md3StateTokens>;
    elevation?: Partial<Md3ElevationTokens>;
    typography?: Partial<Md3TypographyTokens>;
    layout?: Partial<Md3LayoutTokens>;
    motion?: Md3MotionSeedSpec;
  },
): StylePackPackage {
  const base = styleDefaults(styleId, meta?.craft?.controlChrome);
  return {
    id: styleId,
    name: meta?.name ?? styleId,
    description: meta?.description ?? "",
    defaultThemeId: meta?.defaultThemeId ?? `${styleId}-default`,
    colorSystem: meta?.colorSystem ?? "default",
    origin: meta?.origin ?? "bundled",
    ...(meta?.packId ? { packId: meta.packId } : {}),
    ...(meta?.hasPreview ? { hasPreview: meta.hasPreview } : {}),
    ...(meta?.author ? { author: meta.author } : {}),
    ...(meta?.version ? { version: meta.version } : {}),
    ...(typeof meta?.order === "number" && Number.isFinite(meta.order) ? { order: meta.order } : {}),
    revision:
      typeof meta?.revision === "number" && meta.revision >= 1
        ? Math.floor(meta.revision)
        : 1,
    craft: {
      ...base.craft,
      ...(meta?.craft ?? {}),
      surfaceStyle: styleId,
    },
    shape: { ...base.shape, ...(meta?.shape ?? {}) },
    state: { ...base.state, ...(meta?.state ?? {}) },
    elevation: { ...base.elevation, ...(meta?.elevation ?? {}) },
    typography: { ...base.typography, ...(meta?.typography ?? {}) },
    layout: { ...base.layout, ...(meta?.layout ?? {}) },
    motion: mergeMotionSystem(base.motion, meta?.motion),
  };
}

export function compileSchemeAgainstStylePack(
  scheme: ColorSchemeSeedSpec,
  stylePack: StylePackPackage,
): Md3eThemePackage {
  const material = stylePack.craft.surfaceMaterial;
  let generatedLight: Md3ColorRoles;
  let generatedDark: Md3ColorRoles;
  let neutralForCraft: TonalPalette | null = null;

  if (material === "tonal") {
    const gen = generateHctPalettes(scheme);
    generatedLight = gen.light;
    generatedDark = gen.dark;
  } else if (material === "flat") {
    const gen = generateFlatPalettes(scheme);
    generatedLight = gen.light;
    generatedDark = gen.dark;
    neutralForCraft = gen.flatNeutral;
  } else {
    const gen = generateFluentPalettes(scheme);
    generatedLight = gen.light;
    generatedDark = gen.dark;
    neutralForCraft = gen.micaNeutral;
  }

  const light: Md3ColorRoles = {
    ...generatedLight,
    ...scheme.overrides?.light,
  };
  const dark: Md3ColorRoles = {
    ...generatedDark,
    ...scheme.overrides?.dark,
  };

  const derivedCraft =
    material === "tonal" || !neutralForCraft
      ? deriveMd3eCraftColors(light, dark)
      : deriveFluent2CraftColors(neutralForCraft, light, dark);

  const schemeRev =
    typeof scheme.revision === "number" && scheme.revision >= 1
      ? Math.floor(scheme.revision)
      : 1;
  const combinedRevision = ((schemeRev ^ stylePack.revision) >>> 0) || schemeRev;
  const origin = scheme.origin ?? stylePack.origin;

  return {
    id: scheme.id,
    name: scheme.name,
    description: scheme.description,
    seed: scheme.seed.toUpperCase(),
    targetStyle: stylePack.id,
    family: scheme.family || scheme.id,
    revision: combinedRevision,
    builtin: origin !== "user",
    origin,
    ...(scheme.packId ? { packId: scheme.packId } : {}),
    ...(scheme.hasPreview ? { hasPreview: scheme.hasPreview } : {}),
    ...(scheme.targetStyle === "default" && scheme.origin !== "fallback"
      ? { universal: true }
      : {}),
    ...(scheme.author ? { author: scheme.author } : {}),
    ...(scheme.version ? { version: scheme.version } : {}),
    palette: { light, dark },
    preview: {
      light: [light.primary, light.secondary, light.tertiary],
      dark: [dark.primary, dark.secondary, dark.tertiary],
    },
    craft: mergeCraftTokens(stylePack.craft, derivedCraft, stylePack.craft, stylePack.id),
    shape: { ...stylePack.shape },
    state: { ...stylePack.state },
    elevation: { ...stylePack.elevation },
    typography: { ...stylePack.typography },
    layout: { ...stylePack.layout },
    motion: stylePack.motion,
  };
}

export const FRAMEWORK_DEFAULT_COLOR_SEEDS: ReadonlyArray<
  Omit<ColorSchemeSeedSpec, "id" | "targetStyle"> & { suffix: string }
> = [
  {
    suffix: "default",
    name: "默认蓝",
    description: "",
    family: "indigo",
    seed: "#0078D4",
    secondarySeed: "#0F6CBD",
    tertiarySeed: "#038387",
    overrides: {
      light: { primary: "#0067C0", "on-primary": "#FFFFFF" },
      dark: { primary: "#60CDFF", "on-primary": "#00273D" },
    },
  },
  {
    suffix: "teal",
    name: "海沫青",
    description: "",
    family: "deepslate",
    seed: "#038387",
    secondarySeed: "#008272",
    tertiarySeed: "#0078D4",
  },
  {
    suffix: "green",
    name: "森林绿",
    description: "",
    family: "emerald",
    seed: "#107C10",
    secondarySeed: "#498205",
    tertiarySeed: "#038387",
  },
  {
    suffix: "orange",
    name: "赤铜橙",
    description: "",
    family: "terracotta",
    seed: "#CA5010",
    secondarySeed: "#8E562E",
    tertiarySeed: "#986F0B",
  },
];

export function materializeDefaultSchemesForStylePack(
  stylePack: StylePackPackage,
): Md3eThemePackage[] {
  return FRAMEWORK_DEFAULT_COLOR_SEEDS.map((preset) =>
    compileSchemeAgainstStylePack(
      {
        id: `${stylePack.id}-${preset.suffix}`,
        name: preset.name,
        description: preset.description,
        targetStyle: stylePack.id,
        family: preset.family,
        seed: preset.seed,
        secondarySeed: preset.secondarySeed,
        tertiarySeed: preset.tertiarySeed,
        overrides: preset.overrides,
        origin: stylePack.origin === "user" ? "bundled" : stylePack.origin,
        revision: stylePack.revision,
      },
      stylePack,
    ),
  );
}

export function defineMd3eTheme(spec: Md3eThemeSeedSpec): Md3eThemePackage {
  const styleId = spec.targetStyle ?? "material-you";
  const stylePack = createStylePackTemplate(styleId, {
    origin: spec.origin ?? (spec.builtin ? "bundled" : "user"),
    revision: spec.revision,
    craft: { ...styleDefaults("material-you", "md3").craft, ...(spec.craft ?? {}), surfaceStyle: styleId },
    shape: spec.shape,
    state: spec.state,
    elevation: spec.elevation,
    typography: spec.typography,
    layout: spec.layout,
    motion: spec.motion,
  });
  return compileSchemeAgainstStylePack(
    {
      id: spec.id,
      name: spec.name,
      description: spec.description,
      targetStyle: styleId,
      family: spec.family || spec.id,
      seed: spec.seed,
      secondarySeed: spec.secondarySeed,
      tertiarySeed: spec.tertiarySeed,
      chromaBoost: spec.chromaBoost,
      overrides: spec.overrides,
      origin: spec.origin ?? (spec.builtin ? "bundled" : "user"),
      packId: spec.packId,
      hasPreview: spec.hasPreview,
      author: spec.author,
      version: spec.version,
      revision: spec.revision,
    },
    stylePack,
  );
}

export function defineFluent2Theme(spec: Md3eThemeSeedSpec): Md3eThemePackage {
  const styleId = spec.targetStyle ?? "winui3";
  const stylePack = createStylePackTemplate(styleId, {
    origin: spec.origin ?? (spec.builtin ? "bundled" : "user"),
    revision: spec.revision,
    craft: { ...styleDefaults("winui3", "fluent").craft, ...(spec.craft ?? {}), surfaceStyle: styleId },
    shape: spec.shape,
    state: spec.state,
    elevation: spec.elevation,
    typography: spec.typography,
    layout: spec.layout,
    motion: spec.motion,
  });
  return compileSchemeAgainstStylePack(
    {
      id: spec.id,
      name: spec.name,
      description: spec.description,
      targetStyle: styleId,
      family: spec.family || spec.id,
      seed: spec.seed,
      secondarySeed: spec.secondarySeed,
      tertiarySeed: spec.tertiarySeed,
      chromaBoost: spec.chromaBoost,
      overrides: spec.overrides,
      origin: spec.origin ?? (spec.builtin ? "bundled" : "user"),
      packId: spec.packId,
      hasPreview: spec.hasPreview,
      author: spec.author,
      version: spec.version,
      revision: spec.revision,
    },
    stylePack,
  );
}

export function resolveThemeCapabilityAttrs(theme: Md3eThemePackage): ThemeCapabilityAttrs {
  const { craft } = theme;
  const navChrome = craft.navChrome ?? (craft.controlChrome === "md3" ? "rail-pill" : "rail-compact");
  const attrs: ThemeCapabilityAttrs = {
    "data-surface-material": craft.surfaceMaterial,
    "data-control-chrome": craft.controlChrome,
    "data-nav-chrome": navChrome,
    "data-header-chrome": craft.headerChrome,
    "data-turn-layout": craft.turnLayout,
    "data-settings-layout": craft.settingsLayout,
    "data-dialog-layout": craft.dialogLayout ?? "command-bar",
    "data-focus-ring": craft.focusRingStyle,
  };
  validateThemeCapabilities(attrs);
  return attrs;
}

export function deriveUiContractTokens(theme: Md3eThemePackage): {
  shared: Record<string, string>;
  light: Record<string, string>;
  dark: Record<string, string>;
} {
  const { craft } = theme;
  const isImmersive = craft.surfaceMaterial === "immersive";
  const hasOpticalBlur =
    (craft.surfaceMaterial === "mica" || isImmersive) && craft.backdropBlur > 0;
  const isMicaOrFlat =
    craft.surfaceMaterial === "mica" ||
    craft.surfaceMaterial === "flat" ||
    isImmersive;
  const isFlat = craft.surfaceMaterial === "flat";
  const isFluent = craft.controlChrome === "fluent";
  const navChrome = craft.navChrome ?? (isFluent ? "rail-compact" : "rail-pill");
  const isRailPill = navChrome === "rail-pill";
  const isFluentFocus = craft.focusRingStyle === "fluent-dual-ring";
  const specularPct = Math.max(0, Math.min(100, Number(craft.specularRimStrength ?? 0)));
  const ambientPct = Math.max(0, Math.min(100, Number(craft.ambientGlowStrength ?? 0)));
  const micaCardBg =
    "color-mix(in srgb, var(--m3-surface-container-lowest) var(--m3-card-opacity), transparent)";

  const shared: Record<string, string> = {
    "--ui-focus-outline-color": isFluentFocus ? "var(--m3-on-surface)" : "var(--m3-primary)",
    "--ui-focus-shadow": isFluentFocus ? "0 0 0 1px var(--m3-surface)" : "none",
    "--ui-flyout-padding": isMicaOrFlat ? "5px" : "8px",
    "--ui-flyout-backdrop": hasOpticalBlur
      ? "blur(var(--m3-backdrop-blur)) saturate(165%)"
      : "none",
    "--ui-flyout-split-inner-radius": isMicaOrFlat
      ? "var(--m3-flyout-radius)"
      : "var(--m3-shape-md)",
    "--ui-menu-check-display": isFluent ? "none" : "inline-flex",
    "--ui-menu-item-min-height": isFluent ? "34px" : "36px",
    "--ui-menu-item-padding": isFluent ? "6px 12px" : "9px 12px",
    "--ui-menu-item-radius": isFluent ? "var(--m3-control-radius)" : "var(--m3-shape-md)",
    "--ui-menu-item-selected-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 5.5%, transparent)"
      : "var(--m3-secondary-container)",
    "--ui-menu-item-selected-weight": isFluent ? "600" : "500",
    "--ui-card-radius-md": "var(--m3-shape-md)",
    "--ui-card-radius-lg": isMicaOrFlat ? "var(--m3-flyout-radius)" : "var(--m3-shape-lg)",
    "--ui-card-radius-xl": isMicaOrFlat ? "var(--m3-flyout-radius)" : "var(--m3-shape-xl)",
    "--ui-card-hover-overlay-opacity": isMicaOrFlat ? "0" : "0.04",
    "--ui-card-selected-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-primary) 8%, var(--m3-surface-container-lowest))"
      : "var(--m3-primary-container)",
    "--ui-card-selected-color": isMicaOrFlat
      ? "var(--m3-on-surface)"
      : "var(--m3-on-primary-container)",
    "--ui-card-selected-border": isMicaOrFlat ? "var(--craft-card-selected-border)" : "transparent",
    "--ui-card-selected-shadow": isMicaOrFlat
      ? "inset 0 0 0 1px var(--craft-card-selected-border)"
      : "none",
    "--ui-btn-min-height": isFluent ? "32px" : "44px",
    "--ui-btn-sm-min-height": isFluent ? "30px" : "36px",
    "--ui-btn-sm-padding-x": isFluent ? "12px" : "14px",
    "--ui-btn-radius": isFluent ? "var(--m3-control-radius)" : "var(--m3-shape-pill-btn)",
    "--ui-btn-weight": isFluent ? "500" : "var(--m3-weight-label)",
    "--ui-btn-filled-border": isFluent
      ? "1px solid color-mix(in srgb, var(--m3-scrim) 8%, var(--m3-primary))"
      : "0",
    "--ui-btn-filled-border-bottom": isFluent
      ? "color-mix(in srgb, var(--m3-scrim) 22%, var(--m3-primary))"
      : "transparent",
    "--ui-btn-filled-weight": isFluent ? "600" : "var(--m3-weight-label)",
    "--ui-btn-tonal-bg": isFluent
      ? "color-mix(in srgb, var(--m3-surface-container-lowest) 82%, transparent)"
      : "var(--m3-secondary-container)",
    "--ui-btn-tonal-color": isFluent ? "var(--m3-on-surface)" : "var(--m3-on-secondary-container)",
    "--ui-btn-tonal-border": isFluent
      ? "1px solid color-mix(in srgb, var(--m3-on-surface) 9%, transparent)"
      : "0",
    "--ui-btn-tonal-border-bottom": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 16%, transparent)"
      : "transparent",
    "--ui-btn-outlined-bg": isFluent
      ? "color-mix(in srgb, var(--m3-surface-container-lowest) 82%, transparent)"
      : "transparent",
    "--ui-btn-outlined-border": isFluent
      ? "1px solid color-mix(in srgb, var(--m3-on-surface) 9%, transparent)"
      : "1px solid var(--m3-outline)",
    "--ui-btn-outlined-border-bottom": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 16%, transparent)"
      : "var(--m3-outline)",
    "--ui-icon-btn-size": isFluent ? "32px" : "40px",
    "--ui-icon-btn-sm-size": isFluent ? "28px" : "36px",
    "--ui-split-gap": isFluent ? "1px" : "2px",
    "--ui-split-height": isFluent ? "32px" : "40px",
    "--ui-split-trailing-width": isFluent ? "32px" : "40px",
    "--ui-split-leading-radius": isFluent
      ? "var(--m3-control-radius) 0 0 var(--m3-control-radius)"
      : "999px 4px 4px 999px",
    "--ui-split-trailing-radius": isFluent
      ? "0 var(--m3-control-radius) var(--m3-control-radius) 0"
      : "4px 999px 999px 4px",
    "--ui-split-inner-hover-radius": isFluent ? "0px" : "10px",
    "--ui-split-inner-active-radius": isFluent ? "0px" : "14px",
    "--ui-badge-radius": isFluent ? "var(--m3-control-radius)" : "var(--m3-shape-full)",
    "--ui-badge-padding-x": isFluent ? "8px" : "9px",
    "--ui-badge-font-size": isFluent ? "12px" : "13px",
    "--ui-badge-weight": isFluent ? "500" : "var(--m3-weight-label)",
    "--ui-badge-primary-bg": isFluent
      ? "color-mix(in srgb, var(--m3-primary) 12%, transparent)"
      : "var(--m3-primary-container)",
    "--ui-badge-primary-color": isFluent ? "var(--m3-primary)" : "var(--m3-on-primary-container)",
    "--ui-badge-secondary-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 6%, transparent)"
      : "var(--m3-secondary-container)",
    "--ui-badge-secondary-color": isFluent
      ? "var(--m3-on-surface-variant)"
      : "var(--m3-on-secondary-container)",
    "--ui-badge-tertiary-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 6%, transparent)"
      : "var(--m3-tertiary-container)",
    "--ui-badge-tertiary-color": isFluent
      ? "var(--m3-on-surface-variant)"
      : "var(--m3-on-tertiary-container)",
    "--ui-chip-min-height": isFluent ? "30px" : "36px",
    "--ui-chip-padding-x": isFluent ? "12px" : "16px",
    "--ui-chip-radius": isFluent ? "var(--m3-control-radius)" : "var(--m3-shape-pill-btn)",
    "--ui-chip-bg": isFluent
      ? "color-mix(in srgb, var(--m3-surface-container-lowest) 76%, transparent)"
      : "var(--m3-surface-container-low)",
    "--ui-chip-border-color": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 8%, transparent)"
      : "var(--m3-outline-variant)",
    "--ui-chip-color": isFluent ? "var(--m3-on-surface)" : "var(--m3-on-surface-variant)",
    "--ui-chip-hover-bg": isFluent
      ? "var(--m3-surface-container-lowest)"
      : "var(--m3-surface-container-high)",
    "--ui-chip-hover-border-color": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 14%, transparent)"
      : "var(--m3-outline-variant)",
    "--ui-chip-active-bg": isFluent ? "var(--m3-primary)" : "var(--m3-secondary-container)",
    "--ui-chip-active-color": isFluent
      ? "var(--m3-on-primary)"
      : "var(--m3-on-secondary-container)",
    "--ui-chip-active-border-color": isFluent ? "var(--m3-primary)" : "transparent",
    "--ui-segmented-padding": isFluent ? "3px" : "0px",
    "--ui-segmented-radius": isFluent ? "var(--m3-shape-md)" : "0px",
    "--ui-segmented-border": isFluent
      ? "1px solid color-mix(in srgb, var(--m3-on-surface) 7%, transparent)"
      : "0",
    "--ui-segmented-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 5%, transparent)"
      : "transparent",
    "--ui-segmented-item-radius": isFluent ? "var(--m3-control-radius)" : "17px",
    "--ui-segmented-item-sm-radius": isFluent ? "var(--m3-control-radius)" : "15px",
    "--ui-segmented-item-inner-radius": isFluent ? "var(--m3-control-radius)" : "6px",
    "--ui-segmented-item-height": isFluent ? "28px" : "34px",
    "--ui-segmented-item-sm-height": isFluent ? "26px" : "30px",
    "--ui-segmented-item-padding-x": isFluent ? "12px" : "14px",
    "--ui-segmented-item-sm-padding-x": isFluent ? "10px" : "12px",
    "--ui-segmented-item-bg": isFluent ? "transparent" : "var(--m3-surface-container-high)",
    "--ui-segmented-item-hover-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 4.5%, transparent)"
      : "color-mix(in srgb, var(--m3-on-surface) 8%, var(--m3-surface-container-high))",
    "--ui-segmented-item-active-color": isFluent
      ? "var(--m3-on-surface)"
      : "var(--m3-on-secondary-container)",
    "--ui-segmented-item-active-shadow": isFluent
      ? "0 1px 3px color-mix(in srgb, var(--m3-scrim) 10%, transparent), inset 0 0 0 1px color-mix(in srgb, var(--m3-on-surface) 6%, transparent)"
      : "none",
    "--ui-field-radius": isFluent ? "var(--m3-control-radius)" : "var(--m3-shape-md)",
    "--ui-field-border-color": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 10%, transparent)"
      : "var(--m3-outline-variant)",
    "--ui-field-border-bottom-color": isFluent
      ? "var(--craft-control-bottom-stroke)"
      : "var(--m3-outline-variant)",
    "--ui-field-focus-border-color": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 14%, transparent)"
      : "var(--m3-primary)",
    "--ui-field-focus-shadow": isFluent
      ? "inset 0 -1px 0 0 var(--m3-primary)"
      : "0 0 0 1px var(--m3-primary)",
    "--ui-field-stepper-btn-radius": isFluent ? "var(--m3-control-radius)" : "var(--m3-shape-sm)",
    "--ui-selectable-radius": "var(--m3-shape-md)",
    "--ui-selectable-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-on-surface) 8%, transparent)"
      : "var(--m3-outline-variant)",
    "--ui-selectable-hover-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-on-surface) 14%, transparent)"
      : "var(--m3-outline-variant)",
    "--ui-selectable-selected-border-color": isMicaOrFlat
      ? "var(--craft-card-selected-border)"
      : "var(--m3-primary)",
    "--ui-selectable-selected-shadow": isMicaOrFlat
      ? "inset 0 0 0 1px var(--craft-card-selected-border)"
      : "inset 0 0 0 1px var(--m3-primary)",
    "--ui-checkbox-size": isFluent ? "20px" : "18px",
    "--ui-checkbox-radius": isFluent ? "var(--m3-control-radius)" : "2px",
    "--ui-checkbox-border-width": isFluent ? "1px" : "2px",
    "--ui-checkbox-border-color": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 44%, transparent)"
      : "var(--m3-on-surface-variant)",
    "--ui-checkbox-bg": isFluent
      ? "color-mix(in srgb, var(--craft-input-fill) 86%, transparent)"
      : "transparent",
    "--ui-checkbox-hover-border-color": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 58%, transparent)"
      : "var(--m3-on-surface)",
    "--ui-checkbox-hover-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 5%, var(--craft-input-fill))"
      : "color-mix(in srgb, var(--m3-on-surface) 6%, transparent)",
    "--ui-checkbox-check-inset": isFluent ? "2px" : "1px",
    "--ui-radio-border-width": isFluent ? "1px" : "2px",
    "--ui-radio-border-color": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 44%, transparent)"
      : "var(--m3-on-surface-variant)",
    "--ui-radio-bg": isFluent
      ? "color-mix(in srgb, var(--craft-input-fill) 86%, transparent)"
      : "transparent",
    "--ui-radio-checked-border-width": isFluent ? "5px" : "2px",
    "--ui-radio-checked-bg": isFluent ? "var(--m3-on-primary)" : "transparent",
    "--ui-radio-dot-display": isFluent ? "none" : "block",
    "--ui-dialog-radius": isMicaOrFlat ? "var(--m3-flyout-radius)" : "var(--m3-shape-xl)",
    "--ui-dialog-border": isMicaOrFlat
      ? "1px solid color-mix(in srgb, var(--m3-on-surface) 10%, transparent)"
      : "0",
    "--ui-dialog-backdrop-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-scrim) 36%, transparent)"
      : "color-mix(in srgb, var(--m3-scrim) 56%, transparent)",
    "--ui-dialog-backdrop-filter": isMicaOrFlat ? "none" : "blur(4px)",
    "--ui-dialog-actions-padding": isMicaOrFlat ? "14px 24px" : "8px 24px 20px",
    "--ui-dialog-actions-border-top": isMicaOrFlat
      ? "1px solid color-mix(in srgb, var(--m3-on-surface) 7%, transparent)"
      : "0",
    "--ui-dialog-actions-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-surface-container-lowest) 55%, transparent)"
      : "transparent",
    "--ui-disclosure-radius": isMicaOrFlat ? "var(--m3-flyout-radius)" : "var(--m3-shape-md)",
    "--ui-disclosure-bg": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-low)",
    "--ui-alert-radius": isFluent
      ? "var(--m3-control-radius)"
      : isMicaOrFlat
        ? "var(--m3-flyout-radius)"
        : "var(--m3-shape-md)",
    "--ui-alert-border": isMicaOrFlat ? "1px solid transparent" : "0",
    "--ui-alert-close-radius": isFluent ? "var(--m3-control-radius)" : "var(--m3-shape-full)",
    "--ui-rail-width": isRailPill ? "64px" : "52px",
    "--ui-rail-item-radius": isRailPill ? "var(--m3-shape-full)" : "var(--m3-control-radius)",
    "--ui-rail-indicator-display": isRailPill ? "none" : "block",
    "--ui-dock-bar-backdrop": hasOpticalBlur
      ? "blur(var(--m3-backdrop-blur)) saturate(165%)"
      : "none",
    "--ui-specular-rim":
      specularPct > 0
        ? `inset 0 1px 0 0 color-mix(in srgb, var(--craft-elevation-highlight) ${specularPct}%, transparent)`
        : "none",
    "--ui-ambient-glow":
      ambientPct > 0
        ? `0 8px 28px -8px color-mix(in srgb, var(--m3-primary) ${ambientPct}%, transparent)`
        : "none",
  };

  const light: Record<string, string> = {
    "--ui-flyout-bg": isFlat
      ? "var(--craft-menu-surface)"
      : isMicaOrFlat
        ? "color-mix(in srgb, var(--craft-menu-surface) 96%, transparent)"
        : "var(--m3-surface-container-low)",
    "--ui-flyout-border-color": isFlat
      ? "color-mix(in srgb, var(--m3-on-surface) 14%, transparent)"
      : isMicaOrFlat
        ? "color-mix(in srgb, var(--m3-on-surface) 9%, transparent)"
        : "var(--m3-outline-variant)",
    "--ui-flyout-border-width": isMicaOrFlat ? "1px" : "0px",
    "--ui-rail-bg": isFlat
      ? "var(--m3-surface)"
      : isMicaOrFlat
        ? "color-mix(in srgb, var(--m3-surface) 88%, transparent)"
        : "var(--m3-surface-container-low)",
    "--ui-rail-border": isMicaOrFlat
      ? "1px solid color-mix(in srgb, var(--m3-on-surface) 7%, transparent)"
      : "0",
    "--ui-rail-item-active-bg": isRailPill
      ? "var(--m3-secondary-container)"
      : "color-mix(in srgb, var(--m3-on-surface) 6.5%, transparent)",
    "--ui-rail-item-active-color": isRailPill
      ? "var(--m3-on-secondary-container)"
      : "var(--m3-on-surface)",
    "--ui-dock-bar-bg": isFlat
      ? "var(--m3-surface)"
      : isMicaOrFlat
        ? "color-mix(in srgb, var(--m3-surface-container-lowest) 94%, transparent)"
        : "var(--m3-surface-container-low)",
    "--ui-dock-bar-border": "1px solid color-mix(in srgb, var(--m3-on-surface) 8%, transparent)",
    "--ui-card-bg": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container)",
    "--ui-card-bg-lowest": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-lowest)",
    "--ui-card-bg-low": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-low)",
    "--ui-card-bg-high": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-high)",
    "--ui-card-bg-highest": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-highest)",
    "--ui-card-border": isFlat
      ? "var(--m3-border-width) solid color-mix(in srgb, var(--m3-on-surface) 12%, transparent)"
      : isMicaOrFlat
        ? "var(--m3-border-width) solid color-mix(in srgb, var(--m3-on-surface) 7%, transparent)"
        : "1px solid color-mix(in srgb, var(--m3-outline-variant) 70%, transparent)",
    "--ui-card-shadow": isMicaOrFlat ? "none" : "var(--m3-shadow-card-light)",
    "--ui-card-hover-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-surface-container-lowest) 92%, transparent)"
      : "var(--m3-surface-container)",
    "--ui-card-hover-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-on-surface) 13%, transparent)"
      : "color-mix(in srgb, var(--m3-outline-variant) 70%, transparent)",
    "--ui-badge-neutral-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 6%, transparent)"
      : "var(--m3-surface-container)",
    "--ui-segmented-item-active-bg": isFluent
      ? "var(--m3-surface-container-lowest)"
      : "var(--m3-secondary-container)",
    "--ui-field-bg": isFluent
      ? "color-mix(in srgb, var(--craft-input-fill) 86%, transparent)"
      : "var(--m3-surface-container-low)",
    "--ui-field-focus-bg": isFluent ? "var(--craft-input-fill)" : "var(--m3-surface-container-low)",
    "--ui-selectable-bg": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-low)",
    "--ui-selectable-hover-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-surface-container-lowest) 92%, transparent)"
      : "var(--m3-surface-container)",
    "--ui-selectable-selected-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-primary) 9%, var(--m3-surface-container-lowest))"
      : "color-mix(in srgb, var(--m3-primary-container) 36%, var(--m3-surface-container-lowest))",
    "--ui-dialog-bg": "var(--m3-surface-container-lowest)",
    "--ui-disclosure-border": isMicaOrFlat
      ? "1px solid color-mix(in srgb, var(--m3-on-surface) 8%, transparent)"
      : "1px solid color-mix(in srgb, var(--m3-outline-variant) 70%, transparent)",
    "--ui-alert-info-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-info) 8%, var(--m3-surface-container-lowest))"
      : "var(--m3-secondary-container)",
    "--ui-alert-info-color": isMicaOrFlat
      ? "var(--m3-on-surface)"
      : "var(--m3-on-secondary-container)",
    "--ui-alert-info-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-on-surface) 9%, transparent)"
      : "transparent",
    "--ui-alert-info-icon-color": isMicaOrFlat
      ? "var(--m3-info)"
      : "var(--m3-on-secondary-container)",
    "--ui-alert-success-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-success) 10%, var(--m3-surface-container-lowest))"
      : "color-mix(in srgb, var(--m3-success) 15%, var(--m3-surface-container-low))",
    "--ui-alert-success-color": "var(--m3-on-surface)",
    "--ui-alert-success-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-success) 28%, transparent)"
      : "transparent",
    "--ui-alert-success-icon-color": "var(--m3-success)",
    "--ui-alert-warning-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-warning) 11%, var(--m3-surface-container-lowest))"
      : "color-mix(in srgb, var(--m3-warning) 16%, var(--m3-surface-container-low))",
    "--ui-alert-warning-color": "var(--m3-on-surface)",
    "--ui-alert-warning-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-warning) 28%, transparent)"
      : "transparent",
    "--ui-alert-warning-icon-color": "var(--m3-warning)",
    "--ui-alert-error-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-error) 10%, var(--m3-surface-container-lowest))"
      : "var(--m3-error-container)",
    "--ui-alert-error-color": isMicaOrFlat
      ? "var(--m3-on-surface)"
      : "var(--m3-on-error-container)",
    "--ui-alert-error-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-error) 26%, transparent)"
      : "transparent",
    "--ui-alert-error-icon-color": isMicaOrFlat
      ? "var(--m3-error)"
      : "var(--m3-on-error-container)",
  };

  const dark: Record<string, string> = {
    "--ui-flyout-bg": isFlat
      ? "var(--craft-menu-surface)"
      : isMicaOrFlat
        ? "color-mix(in srgb, var(--craft-menu-surface) 96%, transparent)"
        : "var(--m3-surface-container-high)",
    "--ui-flyout-border-color": isFlat
      ? "color-mix(in srgb, var(--m3-on-surface) 14%, transparent)"
      : isMicaOrFlat
        ? "color-mix(in srgb, var(--m3-on-surface) 9%, transparent)"
        : "var(--m3-outline-variant)",
    "--ui-flyout-border-width": isMicaOrFlat ? "1px" : "0px",
    "--ui-rail-bg": isFlat
      ? "var(--m3-surface)"
      : isMicaOrFlat
        ? "color-mix(in srgb, var(--m3-surface) 88%, transparent)"
        : "var(--m3-surface-container)",
    "--ui-rail-border": isMicaOrFlat
      ? "1px solid color-mix(in srgb, var(--m3-on-surface) 8%, transparent)"
      : "0",
    "--ui-rail-item-active-bg": isRailPill
      ? "var(--m3-secondary-container)"
      : "color-mix(in srgb, var(--m3-on-surface) 9%, transparent)",
    "--ui-rail-item-active-color": isRailPill
      ? "var(--m3-on-secondary-container)"
      : "var(--m3-on-surface)",
    "--ui-dock-bar-bg": isFlat
      ? "var(--m3-surface)"
      : isMicaOrFlat
        ? "color-mix(in srgb, var(--m3-surface-container) 94%, transparent)"
        : "var(--m3-surface-container)",
    "--ui-dock-bar-border": "1px solid color-mix(in srgb, var(--m3-on-surface) 10%, transparent)",
    "--ui-card-bg": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container)",
    "--ui-card-bg-lowest": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-lowest)",
    "--ui-card-bg-low": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-low)",
    "--ui-card-bg-high": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-high)",
    "--ui-card-bg-highest": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-highest)",
    "--ui-card-border": isFlat
      ? "var(--m3-border-width) solid color-mix(in srgb, var(--m3-on-surface) 12%, transparent)"
      : isMicaOrFlat
        ? "var(--m3-border-width) solid color-mix(in srgb, var(--m3-on-surface) 7%, transparent)"
        : "0",
    "--ui-card-shadow": "none",
    "--ui-card-hover-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-surface-container) 88%, transparent)"
      : "var(--m3-surface-container)",
    "--ui-card-hover-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-on-surface) 15%, transparent)"
      : "transparent",
    "--ui-badge-neutral-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 6%, transparent)"
      : "var(--m3-surface-container-highest)",
    "--ui-segmented-item-active-bg": isFluent
      ? "var(--m3-surface-container-high)"
      : "var(--m3-secondary-container)",
    "--ui-field-bg": isFluent
      ? "color-mix(in srgb, var(--craft-input-fill) 86%, transparent)"
      : "var(--m3-surface-container)",
    "--ui-field-focus-bg": isFluent ? "var(--craft-input-fill)" : "var(--m3-surface-container)",
    "--ui-selectable-bg": isMicaOrFlat ? micaCardBg : "var(--m3-surface-container-low)",
    "--ui-selectable-hover-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-surface-container-lowest) 92%, transparent)"
      : "var(--m3-surface-container)",
    "--ui-selectable-selected-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-primary) 9%, var(--m3-surface-container-lowest))"
      : "color-mix(in srgb, var(--m3-primary-container) 28%, var(--m3-surface-container))",
    "--ui-dialog-bg": isMicaOrFlat ? "var(--m3-surface-container)" : "var(--m3-surface-container-high)",
    "--ui-disclosure-border": isMicaOrFlat
      ? "1px solid color-mix(in srgb, var(--m3-on-surface) 8%, transparent)"
      : "0",
    "--ui-alert-info-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-info) 13%, var(--m3-surface-container))"
      : "var(--m3-secondary-container)",
    "--ui-alert-info-color": isMicaOrFlat
      ? "var(--m3-on-surface)"
      : "var(--m3-on-secondary-container)",
    "--ui-alert-info-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-on-surface) 11%, transparent)"
      : "transparent",
    "--ui-alert-info-icon-color": isMicaOrFlat
      ? "var(--m3-info)"
      : "var(--m3-on-secondary-container)",
    "--ui-alert-success-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-success) 15%, var(--m3-surface-container))"
      : "color-mix(in srgb, var(--m3-success) 18%, var(--m3-surface-container))",
    "--ui-alert-success-color": "var(--m3-on-surface)",
    "--ui-alert-success-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-success) 30%, transparent)"
      : "transparent",
    "--ui-alert-success-icon-color": "var(--m3-success)",
    "--ui-alert-warning-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-warning) 15%, var(--m3-surface-container))"
      : "color-mix(in srgb, var(--m3-warning) 18%, var(--m3-surface-container))",
    "--ui-alert-warning-color": "var(--m3-on-surface)",
    "--ui-alert-warning-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-warning) 30%, transparent)"
      : "transparent",
    "--ui-alert-warning-icon-color": "var(--m3-warning)",
    "--ui-alert-error-bg": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-error) 15%, var(--m3-surface-container))"
      : "var(--m3-error-container)",
    "--ui-alert-error-color": isMicaOrFlat
      ? "var(--m3-on-surface)"
      : "var(--m3-on-error-container)",
    "--ui-alert-error-border-color": isMicaOrFlat
      ? "color-mix(in srgb, var(--m3-error) 30%, transparent)"
      : "transparent",
    "--ui-alert-error-icon-color": isMicaOrFlat
      ? "var(--m3-error)"
      : "var(--m3-on-error-container)",
  };

  return { shared, light, dark };
}

function serializeVarMap(map: Readonly<Record<string, string>>): string {
  return Object.entries(map)
    .map(([key, value]) => `${key}:${value};`)
    .join("");
}

export function compileThemeTokenPayload(theme: Md3eThemePackage): {
  shared: Record<string, string>;
  light: Record<string, string>;
  dark: Record<string, string>;
} {
  const { craft, shape, state, elevation, typography, layout, motion } = theme;
  const presets = motion.presets;

  resolveThemeCapabilityAttrs(theme);

  const uiTokens = deriveUiContractTokens(theme);
  const shared: Record<string, string> = {
    "--app-font": typography.sans,
    "--app-body-size": `${typography.bodySizePx}px`,
    "--app-width": `${layout.contentWidthPx}px`,
    "--app-section-gap": `${layout.sectionGapPx}px`,
    "--app-grid-gap": `${layout.gridGapPx}px`,
    "--app-panel-radius": `${layout.panelRadiusPx}px`,
    "--app-heading-weight": `${typography.headingWeight}`,
    "--m3-font-display": typography.display,
    "--m3-font-mono": typography.mono,
    "--m3-weight-display": `${typography.displayWeight}`,
    "--m3-weight-label": `${typography.labelWeight}`,
    "--m3-border-width": `${craft.borderWidth}px`,
    "--m3-control-radius": `${craft.controlRadius}px`,
    "--m3-search-radius": `${craft.searchRadius}px`,
    "--m3-flyout-radius": `${craft.flyoutRadius}px`,
    "--m3-backdrop-blur": `${craft.backdropBlur}px`,
    "--m3-card-opacity": `${craft.cardOpacity}%`,
    "--m3-progress-track-height": `${craft.progressTrackHeight}px`,
    "--m3-shape-xs": shape.xs,
    "--m3-shape-sm": shape.sm,
    "--m3-shape-md": shape.md,
    "--m3-shape-lg": shape.lg,
    "--m3-shape-xl": shape.xl,
    "--m3-shape-pill-btn": shape.pillBtn,
    "--m3-shape-full": shape.full,
    "--m3-shape-pressed": shape.pressed,
    "--m3-shape-selected": shape.selected,
    "--m3-state-hover-opacity": `${state.hoverOpacity}`,
    "--m3-state-focus-opacity": `${state.focusOpacity}`,
    "--m3-state-pressed-opacity": `${state.pressedOpacity}`,
    "--m3-state-disabled-opacity": `${state.disabledOpacity}`,
    "--m3-shadow-card-light": elevation.cardLight,
    "--m3-shadow-menu": elevation.menu,
    "--m3-shadow-dialog": elevation.dialog,
    "--m3-motion-spatial-fast": presets.spatialFast.easing,
    "--m3-motion-spatial-fast-duration": `${presets.spatialFast.duration}ms`,
    "--m3-motion-spatial-default": presets.spatialDefault.easing,
    "--m3-motion-spatial-default-duration": `${presets.spatialDefault.duration}ms`,
    "--m3-motion-spatial-slow": presets.spatialSlow.easing,
    "--m3-motion-spatial-slow-duration": `${presets.spatialSlow.duration}ms`,
    "--m3-motion-effect-fast": presets.effectFast.easing,
    "--m3-motion-effect-fast-duration": `${presets.effectFast.duration}ms`,
    "--m3-motion-effect-default": presets.effectDefault.easing,
    "--m3-motion-effect-default-duration": `${presets.effectDefault.duration}ms`,
    "--m3-motion-effect-slow": presets.effectSlow.easing,
    "--m3-motion-effect-slow-duration": `${presets.effectSlow.duration}ms`,
    "--m3-motion-menu-easing": presets.menu.easing,
    "--m3-motion-menu-duration": `${presets.menu.duration}ms`,
    "--m3-motion-menu-distance": `${presets.menu.distance}px`,
    "--m3-motion-menu-scale": `${presets.menu.scale}`,
    "--m3-motion-menu-exit-distance": `${motion.menuExitDistance}px`,
    "--m3-motion-menu-exit-scale": `${motion.menuExitScale}`,
    "--m3-motion-panel-easing": presets.panel.easing,
    "--m3-motion-panel-duration": `${presets.panel.duration}ms`,
    "--m3-motion-panel-distance": `${presets.panel.distance}px`,
    "--m3-motion-panel-scale": `${presets.panel.scale}`,
    "--m3-motion-panel-exit-scale": `${motion.panelExitScale}`,
    "--m3-motion-page-easing": presets.spatialDefault.easing,
    "--m3-motion-page-duration": `${motion.pageDuration}ms`,
    "--m3-motion-page-distance": `${motion.pageDistance}px`,
    "--m3-motion-exit-easing": motion.exitEasing,
    "--m3-motion-exit-fast-duration": `${motion.exitFastDuration}ms`,
    "--m3-motion-exit-default-duration": `${motion.exitDefaultDuration}ms`,
    ...uiTokens.shared,
  };

  const darkAtmosphere =
    elevation.darkAtmospherePercent > 0
      ? `radial-gradient(ellipse 70% 45% at 62% 44%, color-mix(in srgb, var(--m3-primary) ${elevation.darkAtmospherePercent}%, transparent), transparent 72%)`
      : "none";

  const light: Record<string, string> = {
    ...Object.fromEntries(MD3_COLOR_ROLE_KEYS.map((k) => [`--m3-${k}`, theme.palette.light[k]])),
    ...Object.fromEntries(
      THEME_CRAFT_COLOR_KEYS.map((k) => [CRAFT_COLOR_CSS_KEY[k], craft.light[k]]),
    ),
    "--m3-atmosphere-bg": "none",
    ...uiTokens.light,
  };

  const dark: Record<string, string> = {
    ...Object.fromEntries(MD3_COLOR_ROLE_KEYS.map((k) => [`--m3-${k}`, theme.palette.dark[k]])),
    ...Object.fromEntries(
      THEME_CRAFT_COLOR_KEYS.map((k) => [CRAFT_COLOR_CSS_KEY[k], craft.dark[k]]),
    ),
    "--m3-atmosphere-bg": darkAtmosphere,
    ...uiTokens.dark,
  };

  return { shared, light, dark };
}

export function compileThemeCss(theme: Md3eThemePackage): string {
  const { motion } = theme;
  const presets = motion.presets;
  const scale = motion.standardDurationScale;

  const { shared: sharedMap, light: lightMap, dark: darkMap } =
    compileThemeTokenPayload(theme);

  validateTier2TokenPayload({ shared: sharedMap, light: lightMap, dark: darkMap });

  const rootAndLightBlock =
    `:root,[data-theme-variant="light"]{` +
    `${serializeVarMap(sharedMap)}` +
    `${serializeVarMap(lightMap)}` +
    `font-family:var(--app-font);` +
    `font-size:var(--app-body-size);` +
    `}`;

  const darkBlock = `[data-theme-variant="dark"]{${serializeVarMap(darkMap)}}`;

  const standardBlock =
    `[data-md3e-scheme="standard"]{` +
    `--m3-motion-spatial-fast:${presets.spatialFast.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--m3-motion-spatial-fast-duration:${Math.round(presets.spatialFast.duration * scale)}ms;` +
    `--m3-motion-spatial-default:${presets.spatialDefault.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--m3-motion-spatial-default-duration:${Math.round(presets.spatialDefault.duration * scale)}ms;` +
    `--m3-motion-spatial-slow:${presets.spatialSlow.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--m3-motion-spatial-slow-duration:${Math.round(presets.spatialSlow.duration * scale)}ms;` +
    `--m3-shape-pressed:var(--m3-shape-md);` +
    `}`;

  const fallbackBlock =
    `@supports not (animation-timing-function: linear(0, 1)){` +
    `:root{` +
    `--m3-motion-spatial-fast:${presets.spatialFast.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--m3-motion-spatial-default:${presets.spatialDefault.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--m3-motion-spatial-slow:${presets.spatialSlow.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `}}`;

  return `@layer tokens{\n${rootAndLightBlock}\n${darkBlock}\n${standardBlock}\n${fallbackBlock}\n}`;
}
