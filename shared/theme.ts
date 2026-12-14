import {
  Hct,
  TonalPalette,
  argbFromHex,
  hexFromArgb,
} from "@material/material-color-utilities";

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

export interface MotionPreset {
  duration: number;
  easing: string;
  distance: number;
  scale: number;
  track?: "spatial" | "effect";
  standardEasing?: string;
}

export const MD3_COLOR_ROLE_KEYS = [
  "primary",
  "on-primary",
  "primary-container",
  "on-primary-container",
  "primary-fixed",
  "primary-fixed-dim",
  "on-primary-fixed",
  "on-primary-fixed-variant",
  "secondary",
  "on-secondary",
  "secondary-container",
  "on-secondary-container",
  "secondary-fixed",
  "secondary-fixed-dim",
  "on-secondary-fixed",
  "on-secondary-fixed-variant",
  "tertiary",
  "on-tertiary",
  "tertiary-container",
  "on-tertiary-container",
  "tertiary-fixed",
  "tertiary-fixed-dim",
  "on-tertiary-fixed",
  "on-tertiary-fixed-variant",
  "background",
  "on-background",
  "surface",
  "surface-dim",
  "surface-bright",
  "surface-container-lowest",
  "surface-container-low",
  "surface-container",
  "surface-container-high",
  "surface-container-highest",
  "on-surface",
  "on-surface-variant",
  "outline",
  "outline-variant",
  "inverse-surface",
  "inverse-on-surface",
  "inverse-primary",
  "scrim",
  "error",
  "on-error",
  "error-container",
  "on-error-container",
  "warning",
  "success",
  "info",
] as const;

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
  presets: Record<MotionPresetName, MotionPreset>;
}

export interface Md3eThemeSeedSpec {
  id: string;
  name: string;
  description: string;
  seed: string;
  secondarySeed?: string;
  tertiarySeed?: string;
  chromaBoost?: number;
  overrides?: {
    light?: Partial<Md3ColorRoles>;
    dark?: Partial<Md3ColorRoles>;
  };
}

export interface Md3eThemePackage {
  id: string;
  name: string;
  description: string;
  seed: string;
  palette: {
    light: Md3ColorRoles;
    dark: Md3ColorRoles;
  };
  preview: {
    light: readonly [string, string, string];
    dark: readonly [string, string, string];
  };
  shape: Md3ShapeScale;
  state: Md3StateTokens;
  elevation: Md3ElevationTokens;
  typography: Md3TypographyTokens;
  layout: Md3LayoutTokens;
  motion: Md3MotionSystem;
}

const spatialFastPreset: MotionPreset = {
  duration: 320,
  easing:
    "linear(0, 0.012 1%, 0.165 6%, 0.48 14%, 0.775 23%, 0.962 33%, 1.031 44%, 1.033 52%, 1.015 65%, 1.003 80%, 1)",
  standardEasing: "cubic-bezier(0.2, 0, 0, 1)",
  distance: 8,
  scale: 0.98,
  track: "spatial",
};

const spatialDefaultPreset: MotionPreset = {
  duration: 460,
  easing:
    "linear(0, 0.009 1%, 0.125 6%, 0.39 14%, 0.695 23%, 0.92 33%, 1.028 44%, 1.045 53%, 1.024 66%, 1.005 81%, 0.999 92%, 1)",
  standardEasing: "cubic-bezier(0.2, 0, 0, 1)",
  distance: 12,
  scale: 1,
  track: "spatial",
};

const spatialSlowPreset: MotionPreset = {
  duration: 580,
  easing:
    "linear(0, 0.006 1%, 0.095 6%, 0.32 15%, 0.62 26%, 0.865 38%, 0.99 50%, 1.022 61%, 1.014 74%, 1.003 88%, 1)",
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
  mono: '"JetBrains Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Consolas, "Microsoft YaHei UI", "PingFang SC", monospace',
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
  presets: {
    spatialFast: spatialFastPreset,
    spatialDefault: spatialDefaultPreset,
    spatialSlow: spatialSlowPreset,
    effectFast: effectFastPreset,
    effectDefault: effectDefaultPreset,
    effectSlow: effectSlowPreset,
    menu: { ...spatialFastPreset, distance: 8, scale: 0.98 },
    panel: { ...spatialDefaultPreset, distance: 12, scale: 1 },
    feedback: { ...effectDefaultPreset, distance: 0, scale: 0.98 },
  },
};

function toneHex(palette: TonalPalette, tone: number): string {
  return hexFromArgb(palette.tone(tone)).toUpperCase();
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
  const error = TonalPalette.fromHueAndChroma(25, 84);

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
    error: toneHex(error, 40),
    "on-error": toneHex(error, 100),
    "error-container": toneHex(error, 90),
    "on-error-container": toneHex(error, 10),
    warning: toneHex(tertiary, 40),
    success: toneHex(primary, 40),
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
    error: toneHex(error, 80),
    "on-error": toneHex(error, 20),
    "error-container": toneHex(error, 30),
    "on-error-container": toneHex(error, 90),
    warning: toneHex(tertiary, 80),
    success: toneHex(primary, 80),
    info: toneHex(secondary, 80),
  };

  return { light, dark };
}

export function defineMd3eTheme(spec: Md3eThemeSeedSpec): Md3eThemePackage {
  const generated = generateHctPalettes(spec);
  const light: Md3ColorRoles = {
    ...generated.light,
    ...spec.overrides?.light,
  };
  const dark: Md3ColorRoles = {
    ...generated.dark,
    ...spec.overrides?.dark,
  };

  return {
    id: spec.id,
    name: spec.name,
    description: spec.description,
    seed: spec.seed.toUpperCase(),
    palette: { light, dark },
    preview: {
      light: [light.primary, light.secondary, light.tertiary],
      dark: [dark.primary, dark.secondary, dark.tertiary],
    },
    shape: DEFAULT_SHAPE_SCALE,
    state: DEFAULT_STATE_TOKENS,
    elevation: DEFAULT_ELEVATION_TOKENS,
    typography: DEFAULT_TYPOGRAPHY_TOKENS,
    layout: DEFAULT_LAYOUT_TOKENS,
    motion: DEFAULT_MOTION_SYSTEM,
  };
}

export const indigoTheme = defineMd3eTheme({
  id: "indigo",
  name: "星云靛蓝",
  description: "沉静理性靛蓝与星云紫调，契合长文深读与思考复盘",
  seed: "#3B5CCC",
  secondarySeed: "#54627E",
  tertiarySeed: "#7B4F8A",
});

export const deepslateTheme = defineMd3eTheme({
  id: "deepslate",
  name: "深板岩青",
  description: "冷冽青金石蓝与深板岩中性灰，清爽耐看工程风",
  seed: "#2A5C9A",
  secondarySeed: "#44627B",
  tertiarySeed: "#7A5384",
});

export const emeraldTheme = defineMd3eTheme({
  id: "emerald",
  name: "苔原翡翠",
  description: "生机森林绿与矿晶青，清晰高对比流体配色",
  seed: "#156934",
  secondarySeed: "#00657D",
  tertiarySeed: "#7F5600",
  overrides: {
    light: {
      primary: "#156934",
      "primary-container": "#A3F6AD",
      "on-primary-container": "#00210A",
      secondary: "#00657D",
      "secondary-container": "#BCEEFF",
      "on-secondary-container": "#001F27",
      tertiary: "#7F5600",
      "tertiary-container": "#FFDEA7",
      "on-tertiary-container": "#281800",
      background: "#EDF3EE",
      "on-background": "#141D17",
      surface: "#EDF3EE",
      "surface-dim": "#CFDCD3",
      "surface-bright": "#F6FAF7",
      "surface-container-lowest": "#FFFFFF",
      "surface-container-low": "#F6FAF7",
      "surface-container": "#E4ECE6",
      "surface-container-high": "#DAE4DD",
      "surface-container-highest": "#CFDCD3",
      "on-surface": "#141D17",
      "on-surface-variant": "#46544B",
      outline: "#6F7A72",
      "outline-variant": "#CFDAD2",
      "inverse-surface": "#2A322D",
      "inverse-on-surface": "#ECF2ED",
      "inverse-primary": "#7CE08A",
    },
    dark: {
      primary: "#7CE08A",
      "on-primary": "#003915",
      "primary-container": "#0E5225",
      "on-primary-container": "#9AFCA6",
      secondary: "#67D4F1",
      "on-secondary": "#003642",
      "secondary-container": "#004E5F",
      "on-secondary-container": "#B3ECFF",
      tertiary: "#F5C16C",
      "on-tertiary": "#442B00",
      "tertiary-container": "#624000",
      "on-tertiary-container": "#FFDDA6",
      background: "#0E1411",
      "on-background": "#E1E8E2",
      surface: "#0E1411",
      "surface-dim": "#0E1411",
      "surface-bright": "#333C36",
      "surface-container-lowest": "#0A0F0C",
      "surface-container-low": "#151C18",
      "surface-container": "#19221D",
      "surface-container-high": "#232C26",
      "surface-container-highest": "#2D3731",
      "on-surface": "#E1E8E2",
      "on-surface-variant": "#BFC9C1",
      outline: "#89938C",
      "outline-variant": "#3F4942",
      "inverse-surface": "#E1E8E2",
      "inverse-on-surface": "#2A322D",
      "inverse-primary": "#1B6D38",
    },
  },
});

export const terracottaTheme = defineMd3eTheme({
  id: "terracotta",
  name: "陶瓦暖珀",
  description: "陶瓦暖褐与琥珀金调，夜间阅读温润护眼",
  seed: "#9C4421",
  secondarySeed: "#77574B",
  tertiarySeed: "#6D5E28",
});

export const DEFAULT_THEME_ID = "indigo";

export const builtinThemes: readonly Md3eThemePackage[] = [
  indigoTheme,
  deepslateTheme,
  emeraldTheme,
  terracottaTheme,
];

export const builtinThemeMap: ReadonlyMap<string, Md3eThemePackage> = new Map(
  builtinThemes.map((item) => [item.id, item]),
);

export const defaultTheme: Md3eThemePackage = indigoTheme;

export function resolveThemePackage(
  themeId?: string | null,
): Md3eThemePackage {
  if (themeId && builtinThemeMap.has(themeId)) {
    return builtinThemeMap.get(themeId)!;
  }
  return defaultTheme;
}

function serializeColorVars(roles: Md3ColorRoles): string {
  return MD3_COLOR_ROLE_KEYS.map((key) => `--m3-${key}:${roles[key]};`).join(
    "",
  );
}

export function compileThemeCss(theme: Md3eThemePackage): string {
  const { shape, state, elevation, typography, layout, motion } = theme;
  const presets = motion.presets;
  const scale = motion.standardDurationScale;

  const sharedVars =
    `--app-font:${typography.sans};` +
    `--app-body-size:${typography.bodySizePx}px;` +
    `--app-width:${layout.contentWidthPx}px;` +
    `--app-section-gap:${layout.sectionGapPx}px;` +
    `--app-grid-gap:${layout.gridGapPx}px;` +
    `--app-panel-radius:${layout.panelRadiusPx}px;` +
    `--app-heading-weight:${typography.headingWeight};` +
    `--m3-font-display:${typography.display};` +
    `--m3-font-mono:${typography.mono};` +
    `--m3-weight-display:${typography.displayWeight};` +
    `--m3-weight-label:${typography.labelWeight};` +
    `--m3-shape-xs:${shape.xs};` +
    `--m3-shape-sm:${shape.sm};` +
    `--m3-shape-md:${shape.md};` +
    `--m3-shape-lg:${shape.lg};` +
    `--m3-shape-xl:${shape.xl};` +
    `--m3-shape-pill-btn:${shape.pillBtn};` +
    `--m3-shape-full:${shape.full};` +
    `--m3-shape-pressed:${shape.pressed};` +
    `--m3-shape-selected:${shape.selected};` +
    `--m3-state-hover-opacity:${state.hoverOpacity};` +
    `--m3-state-focus-opacity:${state.focusOpacity};` +
    `--m3-state-pressed-opacity:${state.pressedOpacity};` +
    `--m3-state-disabled-opacity:${state.disabledOpacity};` +
    `--m3-shadow-card-light:${elevation.cardLight};` +
    `--m3-shadow-menu:${elevation.menu};` +
    `--m3-shadow-dialog:${elevation.dialog};` +
    `--m3-motion-spatial-fast:${presets.spatialFast.easing};` +
    `--m3-motion-spatial-fast-duration:${presets.spatialFast.duration}ms;` +
    `--m3-motion-spatial-default:${presets.spatialDefault.easing};` +
    `--m3-motion-spatial-default-duration:${presets.spatialDefault.duration}ms;` +
    `--m3-motion-spatial-slow:${presets.spatialSlow.easing};` +
    `--m3-motion-spatial-slow-duration:${presets.spatialSlow.duration}ms;` +
    `--m3-motion-effect-fast:${presets.effectFast.easing};` +
    `--m3-motion-effect-fast-duration:${presets.effectFast.duration}ms;` +
    `--m3-motion-effect-default:${presets.effectDefault.easing};` +
    `--m3-motion-effect-default-duration:${presets.effectDefault.duration}ms;` +
    `--m3-motion-effect-slow:${presets.effectSlow.easing};` +
    `--m3-motion-effect-slow-duration:${presets.effectSlow.duration}ms;`;

  const darkAtmosphere =
    elevation.darkAtmospherePercent > 0
      ? `radial-gradient(ellipse 70% 45% at 62% 44%, color-mix(in srgb, var(--m3-primary) ${elevation.darkAtmospherePercent}%, transparent), transparent 72%)`
      : "none";

  const rootAndLightBlock =
    `:root,[data-theme-variant="light"]{` +
    `${sharedVars}` +
    `${serializeColorVars(theme.palette.light)}` +
    `--m3-atmosphere-bg:none;` +
    `font-family:var(--app-font);` +
    `font-size:var(--app-body-size);` +
    `}`;

  const darkBlock =
    `[data-theme-variant="dark"]{` +
    `${serializeColorVars(theme.palette.dark)}` +
    `--m3-atmosphere-bg:${darkAtmosphere};` +
    `}`;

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
