import {
  DEFAULT_BLUE_SEED,
  compileSchemeAgainstStylePack,
  createStylePackTemplate,
  isValidSurfaceStyleId,
  materializeDefaultSchemesForStylePack,
  type ColorSchemeSeedSpec,
  type Md3eThemePackage,
  type StylePackPackage,
  type StylePackSummary,
  type SurfaceStyleId,
} from "./theme-core";
import { FLUENT_UI_PRESET } from "./theme-ui-presets";
import { PRODUCT } from "./product";

export const DEFAULT_SURFACE_STYLE: SurfaceStyleId = "default";
export const DEFAULT_THEME_ID = "default";

const LEGACY_STYLE_ID_ALIASES: Readonly<Record<string, string>> = {
  fluent2: "winui3",
  md3e: "material-you",
};

const LEGACY_THEME_ID_ALIASES: Readonly<Record<string, string>> = {
  "fluent-windows-blue": "winui-blue",
  "fluent-indigo": "winui-blue",
  "fluent-spruce-teal": "winui-teal",
  "fluent-deepslate": "winui-teal",
  "fluent-forest-green": "winui-green",
  "fluent-emerald": "winui-green",
  "fluent-copper-orange": "winui-orange",
  "fluent-terracotta": "winui-orange",
  "fluent-orchid": "winui-orchid",
  "fluent-lapis": "winui-orchid",
};

/**
 * 产品蓝色基线：首屏和缺包时可独立渲染，绝不混入已安装主题包列表。
 */
export const fallbackStylePack: StylePackPackage = createStylePackTemplate(
  DEFAULT_SURFACE_STYLE,
  {
    name: "Default",
    description: "",
    defaultThemeId: DEFAULT_THEME_ID,
    colorSystem: "fluent",
    ui: FLUENT_UI_PRESET,
    capabilities: { iconSet: "fluent" },
    origin: "fallback",
    revision: 1,
  },
);

export const fluentWindowsBlueTheme: Md3eThemePackage = compileSchemeAgainstStylePack(
  {
    ...DEFAULT_BLUE_SEED,
    id: DEFAULT_THEME_ID,
    targetStyle: DEFAULT_SURFACE_STYLE,
    origin: "fallback",
    revision: 1,
  },
  fallbackStylePack,
);

export const fallbackTheme: Md3eThemePackage = fluentWindowsBlueTheme;
export const defaultTheme: Md3eThemePackage = fallbackTheme;

export const builtinStylePacks: readonly StylePackPackage[] = [fallbackStylePack];
export const builtinThemes: readonly Md3eThemePackage[] = [fallbackTheme];

export const builtinThemeMap: ReadonlyMap<string, Md3eThemePackage> = new Map(
  builtinThemes.map((item) => [item.id, item]),
);

export function normalizeLegacyStyleId(styleId: string): string {
  return LEGACY_STYLE_ID_ALIASES[styleId] ?? styleId;
}

export function normalizeLegacyThemeId(themeId: string): string {
  return LEGACY_THEME_ID_ALIASES[themeId] ?? themeId;
}

export function isRegisteredSurfaceStyle(
  raw: unknown,
  stylePacks?: readonly StylePackSummary[],
): raw is SurfaceStyleId {
  if (typeof raw !== "string") return false;
  const normalized = normalizeLegacyStyleId(raw);
  if (stylePacks && stylePacks.length > 0) {
    return stylePacks.some((pack) => pack.id === normalized);
  }
  return normalized === DEFAULT_SURFACE_STYLE || isValidSurfaceStyleId(normalized);
}

/**
 * 组装已加载的主题包目录清单。
 * 若未安装任何风格包与配色包，严格返回空数组 `{ stylePacks: [], themes: [] }`，不向注册表注入框架基线包。
 */
export function assembleThemeCatalog(input: {
  stylePacks?: readonly StylePackPackage[];
  themes?: readonly Md3eThemePackage[];
  universalSchemes?: readonly ColorSchemeSeedSpec[];
}): {
  stylePacks: StylePackPackage[];
  themes: Md3eThemePackage[];
} {
  const activeStylePacks: StylePackPackage[] = input.stylePacks
    ? [...input.stylePacks].sort(
        (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
      )
    : [];

  const styleMap = new Map<string, StylePackPackage>(
    activeStylePacks.map((pack) => [pack.id, pack]),
  );

  const themesById = new Map<string, Md3eThemePackage>();
  for (const theme of input.themes ?? []) {
    if (
      activeStylePacks.length > 0
        ? !styleMap.has(theme.targetStyle)
        : theme.targetStyle !== DEFAULT_SURFACE_STYLE
    ) {
      continue;
    }
    themesById.set(theme.id, theme);
  }

  for (const pack of activeStylePacks) {
    const hasOwnThemes = Array.from(themesById.values()).some(
      (t) => t.targetStyle === pack.id,
    );
    if (pack.colorSystem === "default" || !hasOwnThemes) {
      for (const generated of materializeDefaultSchemesForStylePack(pack)) {
        if (!themesById.has(generated.id)) {
          themesById.set(generated.id, generated);
        }
      }
    }
  }

  const targetPacksForUniversal =
    activeStylePacks.length > 0 ? activeStylePacks : [fallbackStylePack];
  for (const scheme of input.universalSchemes ?? []) {
    for (const pack of targetPacksForUniversal) {
      const derivedId =
        pack.id === targetPacksForUniversal[0]?.id
          ? scheme.id
          : `${scheme.id}--${pack.id}`;
      if (themesById.has(derivedId)) continue;
      const compiled = compileSchemeAgainstStylePack(
        {
          ...scheme,
          id: derivedId,
          family: scheme.family || scheme.id,
          targetStyle: "default",
        },
        pack,
      );
      themesById.set(compiled.id, compiled);
    }
  }

  return {
    stylePacks: activeStylePacks,
    themes: Array.from(themesById.values()),
  };
}

export function themesForPack(
  styleId: SurfaceStyleId,
  themes: readonly Md3eThemePackage[] = [],
): Md3eThemePackage[] {
  const normalized = normalizeLegacyStyleId(styleId);
  return themes.filter((t) => t.targetStyle === normalized);
}

export function resolveThemePackage(
  themeId?: string | null,
  themes: readonly Md3eThemePackage[] = [],
  stylePacks: readonly StylePackSummary[] = [],
): Md3eThemePackage {
  if (themes.length === 0) {
    return fallbackTheme;
  }
  if (themeId && themeId !== DEFAULT_THEME_ID) {
    const normalizedId = normalizeLegacyThemeId(themeId);
    const found = themes.find((t) => t.id === normalizedId);
    if (found) return found;
  }
  // 只在选择阶段按产品配置寻找随附配色。目录顺序和同名用户包都不能改变默认外观。
  const styleId = normalizeLegacyStyleId(PRODUCT.defaultStyle ?? "");
  const defaultId = normalizeLegacyThemeId(PRODUCT.defaultThemeId ?? "");
  const installed = stylePacks.find(p => p.id === styleId && p.origin === "bundled");
  if (!installed) return fallbackTheme;
  return themes.find(t => t.id === defaultId && t.targetStyle === installed.id && t.origin === "bundled")
    ?? fallbackTheme;
}

export function resolveCounterpartThemeId(
  currentThemeId: string,
  targetStyleId: SurfaceStyleId,
  themes: readonly Md3eThemePackage[] = [],
  stylePacks: readonly StylePackSummary[] = [],
): string {
  const normalizedStyle = normalizeLegacyStyleId(targetStyleId);
  const targetThemes = themesForPack(normalizedStyle, themes);
  if (targetThemes.length === 0) return DEFAULT_THEME_ID;
  const current = resolveThemePackage(currentThemeId, themes, stylePacks);
  if (
    current.targetStyle === normalizedStyle &&
    targetThemes.some((t) => t.id === current.id)
  ) {
    return current.id;
  }
  const sameFamily = targetThemes.find((t) => t.family === current.family);
  if (sameFamily) return sameFamily.id;
  const packMeta = stylePacks.find((p) => p.id === normalizedStyle);
  if (packMeta && targetThemes.some((t) => t.id === packMeta.defaultThemeId)) {
    return packMeta.defaultThemeId;
  }
  return targetThemes[0]?.id ?? DEFAULT_THEME_ID;
}
