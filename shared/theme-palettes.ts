import {
  Hct,
  TonalPalette,
  argbFromHex,
} from "@material/material-color-utilities";
import {
  deriveAccentCraftColors,
  deriveTonalCraftColors,
  PRODUCT_STYLE_DEFAULTS,
  toneHex,
  type ColorSchemeSeedSpec,
  type CraftSeedSpec,
  type ThemeColorRoles,
  type ThemeElevationTokens,
  type ThemeLayoutTokens,
  type ThemeMotionSeedSpec,
  type ThemeMotionSystem,
  type ThemeShapeScale,
  type ThemeStateTokens,
  type ThemeTypographyTokens,
  type ThemePackage,
  type StylePackPackage,
  type SurfaceStyleId,
} from "./theme-types-defaults";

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
}): { light: ThemeColorRoles; dark: ThemeColorRoles } {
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

  const light: ThemeColorRoles = {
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

  const dark: ThemeColorRoles = {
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

export function generateAccentPalettes(spec: {
  seed: string;
  secondarySeed?: string;
  tertiarySeed?: string;
  chromaBoost?: number;
}): {
  light: ThemeColorRoles;
  dark: ThemeColorRoles;
  accentNeutral: TonalPalette;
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
  const accentNeutral = TonalPalette.fromHueAndChroma(seedHct.hue, 3);
  const semantic = createSemanticPalettes();

  const light: ThemeColorRoles = {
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
    "on-background": toneHex(accentNeutral, 10),
    surface: toneHex(micaLightCanvas, 95),
    "surface-dim": toneHex(micaLightCanvas, 90),
    "surface-bright": "#FFFFFF",
    "surface-container-lowest": "#FFFFFF",
    "surface-container-low": toneHex(accentNeutral, 98),
    "surface-container": toneHex(micaLightCanvas, 92),
    "surface-container-high": toneHex(micaLightCanvas, 89),
    "surface-container-highest": toneHex(micaLightCanvas, 86),
    "on-surface": toneHex(accentNeutral, 10),
    "on-surface-variant": toneHex(accentNeutral, 38),
    outline: toneHex(accentNeutral, 56),
    "outline-variant": toneHex(accentNeutral, 88),
    "inverse-surface": toneHex(accentNeutral, 20),
    "inverse-on-surface": toneHex(accentNeutral, 96),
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

  const dark: ThemeColorRoles = {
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
    "on-background": toneHex(accentNeutral, 96),
    surface: toneHex(micaDarkCanvas, 12),
    "surface-dim": toneHex(micaDarkCanvas, 9),
    "surface-bright": toneHex(micaDarkCanvas, 26),
    "surface-container-lowest": toneHex(micaDarkCanvas, 18),
    "surface-container-low": toneHex(micaDarkCanvas, 16),
    "surface-container": toneHex(micaDarkCanvas, 21),
    "surface-container-high": toneHex(micaDarkCanvas, 24),
    "surface-container-highest": toneHex(micaDarkCanvas, 28),
    "on-surface": toneHex(accentNeutral, 96),
    "on-surface-variant": toneHex(accentNeutral, 76),
    outline: toneHex(accentNeutral, 50),
    "outline-variant": toneHex(micaDarkCanvas, 24),
    "inverse-surface": toneHex(accentNeutral, 92),
    "inverse-on-surface": toneHex(accentNeutral, 14),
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

  return { light, dark, accentNeutral };
}

export function generateFlatPalettes(spec: {
  seed: string;
  secondarySeed?: string;
  tertiarySeed?: string;
  chromaBoost?: number;
}): {
  light: ThemeColorRoles;
  dark: ThemeColorRoles;
  flatNeutral: TonalPalette;
} {
  const base = generateAccentPalettes(spec);
  const seedHct = Hct.fromInt(argbFromHex(spec.seed));
  const flatNeutral = TonalPalette.fromHueAndChroma(seedHct.hue, 1.5);
  const light: ThemeColorRoles = {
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
  const dark: ThemeColorRoles = {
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

export function mergeMotionSystem(
  base: ThemeMotionSystem,
  override?: ThemeMotionSeedSpec,
): ThemeMotionSystem {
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

export function createStylePackTemplate(
  styleId: SurfaceStyleId,
  meta?: Partial<Pick<StylePackPackage,
    "name" | "description" | "defaultThemeId" | "colorSystem" | "paletteMode" | "origin" | "packId" | "hasPreview" |
    "author" | "version" | "order" | "revision" | "ui" | "capabilities"
  >> & {
    craft?: CraftSeedSpec;
    shape?: Partial<ThemeShapeScale>;
    state?: Partial<ThemeStateTokens>;
    elevation?: Partial<ThemeElevationTokens>;
    typography?: Partial<ThemeTypographyTokens>;
    layout?: Partial<ThemeLayoutTokens>;
    motion?: ThemeMotionSeedSpec;
  },
): StylePackPackage {
  const base = PRODUCT_STYLE_DEFAULTS;
  return {
    id: styleId,
    name: meta?.name ?? styleId,
    description: meta?.description ?? "",
    defaultThemeId: meta?.defaultThemeId ?? `${styleId}-default`,
    colorSystem: meta?.colorSystem ?? "default",
    paletteMode: meta?.paletteMode ?? "accent",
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
    ui: meta?.ui,
    capabilities: meta?.capabilities,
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
): ThemePackage {
  const paletteSystem = stylePack.paletteMode;
  let generatedLight: ThemeColorRoles;
  let generatedDark: ThemeColorRoles;
  let neutralForCraft: TonalPalette | null = null;

  if (paletteSystem === "tonal") {
    const gen = generateHctPalettes(scheme);
    generatedLight = gen.light;
    generatedDark = gen.dark;
  } else if (paletteSystem === "flat") {
    const gen = generateFlatPalettes(scheme);
    generatedLight = gen.light;
    generatedDark = gen.dark;
    neutralForCraft = gen.flatNeutral;
  } else {
    const gen = generateAccentPalettes(scheme);
    generatedLight = gen.light;
    generatedDark = gen.dark;
    neutralForCraft = gen.accentNeutral;
  }

  const light: ThemeColorRoles = {
    ...generatedLight,
    ...scheme.overrides?.light,
  };
  const dark: ThemeColorRoles = {
    ...generatedDark,
    ...scheme.overrides?.dark,
  };

  const derivedCraft =
    paletteSystem === "tonal" || !neutralForCraft
      ? deriveTonalCraftColors(light, dark)
      : deriveAccentCraftColors(neutralForCraft, light, dark);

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
    ui: stylePack.ui,
    capabilities: stylePack.capabilities,
    craft: {
      ...stylePack.craft,
      surfaceStyle: stylePack.id,
      light: { ...derivedCraft.light, ...stylePack.craft.light },
      dark: { ...derivedCraft.dark, ...stylePack.craft.dark },
    },
    shape: { ...stylePack.shape },
    state: { ...stylePack.state },
    elevation: { ...stylePack.elevation },
    typography: { ...stylePack.typography },
    layout: { ...stylePack.layout },
    motion: stylePack.motion,
  };
}

export const DEFAULT_BLUE_SEED = {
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
} satisfies Omit<ColorSchemeSeedSpec, "id" | "targetStyle">;

export const FRAMEWORK_DEFAULT_COLOR_SEEDS: ReadonlyArray<
  Omit<ColorSchemeSeedSpec, "id" | "targetStyle"> & { suffix: string }
> = [
  { suffix: "default", ...DEFAULT_BLUE_SEED },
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
): ThemePackage[] {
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
