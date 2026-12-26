import {
  DEFAULT_TYPOGRAPHY_TOKENS,
  FLUENT2_TYPOGRAPHY_TOKENS,
  MD3_COLOR_ROLE_KEYS,
  THEME_CRAFT_COLOR_KEYS,
  isValidSurfaceStyleId,
  styleDefaults,
  type ColorSchemeSeedSpec,
  type CraftSeedSpec,
  type Md3ColorRoleKey,
  type Md3ColorRoles,
  type Md3ElevationTokens,
  type Md3LayoutTokens,
  type Md3MotionSeedSpec,
  type Md3ShapeScale,
  type Md3StateTokens,
  type Md3TypographyTokens,
  type Md3eThemePackage,
  type MotionPreset,
  type MotionPresetName,
  type StylePackPackage,
  type SurfaceStyleId,
  type ThemeControlChrome,
  type ThemeCraftColorKey,
  type ThemeCraftModeColors,
  type ThemeDialogLayout,
  type ThemeNavChrome,
  type ThemePackOrigin,
  type ThemeSurfaceMaterial,
} from "./theme";

export const SAFE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
export const SAFE_FAMILY_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const HEX_6_RE = /^#[0-9a-fA-F]{6}$/;
export const HEX_6_OR_8_RE = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
export const PX_VALUE_RE = /^\d+(?:\.\d+)?px$/;
export const FORBIDDEN_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "css",
  "rawCss",
  "style",
  "script",
  "uiContract",
  "cssVars",
  "tokens",
]);
export const UNSAFE_CSS_RE =
  /(?:url\s*\(|@import|expression\s*\(|<\s*style|<\s*script|javascript:)/i;

export const COLOR_ROLE_SET = new Set<string>(MD3_COLOR_ROLE_KEYS);
export const CRAFT_COLOR_SET = new Set<string>(THEME_CRAFT_COLOR_KEYS);

export const COLOR_SCHEME_TOP_KEYS = [
  "schemaVersion",
  "kind",
  "id",
  "name",
  "description",
  "author",
  "version",
  "targetStyle",
  "family",
  "seed",
  "secondarySeed",
  "tertiarySeed",
  "chromaBoost",
  "overrides",
] as const;

export const STYLE_PACK_TOP_KEYS = [
  ...COLOR_SCHEME_TOP_KEYS,
  "order",
  "defaultScheme",
  "defaultThemeId",
  "colorSystem",
  "schemes",
  "craft",
  "shape",
  "state",
  "elevation",
  "typography",
  "layout",
  "motion",
] as const;

export const BUNDLED_SCHEME_KEYS = new Set([
  "id",
  "name",
  "description",
  "order",
  "author",
  "version",
  "family",
  "seed",
  "secondarySeed",
  "tertiarySeed",
  "chromaBoost",
  "overrides",
]);

export const CRAFT_KEYS = new Set([
  "surfaceStyle",
  "surfaceMaterial",
  "controlChrome",
  "navChrome",
  "borderWidth",
  "controlRadius",
  "searchRadius",
  "flyoutRadius",
  "backdropBlur",
  "cardOpacity",
  "specularRimStrength",
  "ambientGlowStrength",
  "progressTrackHeight",
  "headerChrome",
  "turnLayout",
  "settingsLayout",
  "dialogLayout",
  "focusRingStyle",
  "light",
  "dark",
]);

export const SHAPE_KEYS = new Set<keyof Md3ShapeScale>([
  "xs",
  "sm",
  "md",
  "lg",
  "xl",
  "pillBtn",
  "pressed",
  "selected",
  "full",
]);

export const STATE_KEYS = new Set<keyof Md3StateTokens>([
  "hoverOpacity",
  "focusOpacity",
  "pressedOpacity",
  "disabledOpacity",
]);

export const LAYOUT_KEYS = new Set<keyof Md3LayoutTokens>([
  "contentWidthPx",
  "sectionGapPx",
  "gridGapPx",
  "panelRadiusPx",
]);

export const MOTION_PRESET_NAMES = new Set<MotionPresetName>([
  "spatialFast",
  "spatialDefault",
  "spatialSlow",
  "effectFast",
  "effectDefault",
  "effectSlow",
  "menu",
  "panel",
  "feedback",
]);

export const ALLOWED_FONT_STACKS = new Set([
  DEFAULT_TYPOGRAPHY_TOKENS.sans,
  DEFAULT_TYPOGRAPHY_TOKENS.display,
  DEFAULT_TYPOGRAPHY_TOKENS.mono,
  '"Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", system-ui, -apple-system, sans-serif',
  '"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", system-ui, -apple-system, sans-serif',
  '"Segoe UI Variable Display", "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", system-ui, -apple-system, sans-serif',
  FLUENT2_TYPOGRAPHY_TOKENS.sans,
  FLUENT2_TYPOGRAPHY_TOKENS.display,
  "system-ui, -apple-system, sans-serif",
  "ui-monospace, monospace",
]);

export interface CompiledDeclarativeThemePack {
  kind: "style-pack" | "color-scheme";
  packId: string;
  stylePack?: StylePackPackage;
  themes: Md3eThemePackage[];
  universalScheme?: ColorSchemeSeedSpec;
}

export interface CompileThemePackOptions {
  revision?: number;
  origin?: ThemePackOrigin;
  packId?: string;
  hasPreview?: boolean;
  forbidIds?: ReadonlySet<string>;
  knownStylePacks?: ReadonlyMap<string, StylePackPackage>;
}

export function assertPlainObject(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label} 包含非法原型`);
  }
  for (const key of Object.getOwnPropertyNames(val)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label} 包含禁止的字段：${key}`);
    }
  }
  return val as Record<string, unknown>;
}

export function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`${label} 包含未授权的字段：${key}`);
    }
  }
}

export function assertSafeString(val: unknown, label: string, maxLen = 240): string {
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`${label} 必须为非空字符串`);
  }
  if (val.length > maxLen || /[\u0000-\u001f\u007f]/.test(val)) {
    throw new Error(`${label} 长度超限或包含控制字符`);
  }
  if (UNSAFE_CSS_RE.test(val)) {
    throw new Error(`${label} 包含禁止的脚本或外链引用语法`);
  }
  return val.trim();
}

export function assertFiniteRange(
  val: unknown,
  min: number,
  max: number,
  label: string,
): number {
  if (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max) {
    throw new Error(`${label} 必须在 ${min} 至 ${max} 之间`);
  }
  return val;
}

export function assertSafeEasing(val: unknown, label: string): string {
  const s = assertSafeString(val, label, 80);
  const match = s.match(
    /^cubic-bezier\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^)]+)\)$/,
  );
  if (!match) {
    throw new Error(`${label} 必须是合规的 cubic-bezier(x1, y1, x2, y2) 曲线`);
  }
  const nums = match.slice(1).map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 1)) {
    throw new Error(`${label} 不允许负值或大于 1 的过冲控制点`);
  }
  return s;
}

export function assertSafeShadow(val: unknown, label: string): string {
  const s = assertSafeString(val, label, 180);
  if (/[;{}<>]/.test(s)) {
    throw new Error(`${label} 包含非法字符`);
  }
  return s;
}

export function validateOverrides(
  raw: unknown,
  labelPrefix = "overrides",
): { light?: Partial<Md3ColorRoles>; dark?: Partial<Md3ColorRoles> } | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, labelPrefix);
  assertAllowedKeys(obj, new Set(["light", "dark"]), labelPrefix);
  const out: { light?: Partial<Md3ColorRoles>; dark?: Partial<Md3ColorRoles> } = {};
  for (const mode of ["light", "dark"] as const) {
    if (obj[mode] === undefined) continue;
    const mapObj = assertPlainObject(obj[mode], `${labelPrefix}.${mode}`);
    const parsed: Partial<Md3ColorRoles> = {};
    for (const [role, hexVal] of Object.entries(mapObj)) {
      if (!COLOR_ROLE_SET.has(role)) {
        throw new Error(`${labelPrefix}.${mode} 包含未知色彩角色：${role}`);
      }
      const hex = assertSafeString(hexVal, `${labelPrefix}.${mode}.${role}`, 16);
      if (!HEX_6_OR_8_RE.test(hex)) {
        throw new Error(
          `${labelPrefix}.${mode}.${role} 必须是 #RRGGBB 或 #RRGGBBAA Hex 颜色`,
        );
      }
      parsed[role as Md3ColorRoleKey] = hex.toUpperCase();
    }
    out[mode] = parsed;
  }
  return out;
}

export function validateCraftModeColors(
  raw: unknown,
  mode: "light" | "dark",
): Partial<ThemeCraftModeColors> | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, `craft.${mode}`);
  const out: Partial<ThemeCraftModeColors> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (!CRAFT_COLOR_SET.has(key)) {
      throw new Error(`craft.${mode} 包含未授权的字段：${key}`);
    }
    const hex = assertSafeString(val, `craft.${mode}.${key}`, 12).toUpperCase();
    if (!HEX_6_RE.test(hex)) {
      throw new Error(`craft.${mode}.${key} 必须是 #RRGGBB Hex 颜色`);
    }
    out[key as ThemeCraftColorKey] = hex;
  }
  return out;
}

export function validateCraft(
  raw: unknown,
  styleId: SurfaceStyleId,
): CraftSeedSpec | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, "craft");
  assertAllowedKeys(obj, CRAFT_KEYS, "craft");
  const defaults = styleDefaults(styleId).craft;
  const out: CraftSeedSpec = {};

  if (obj.surfaceStyle !== undefined) {
    if (!isValidSurfaceStyleId(obj.surfaceStyle) || obj.surfaceStyle !== styleId) {
      throw new Error(
        `craft.surfaceStyle (${String(obj.surfaceStyle)}) 必须与风格标识 (${styleId}) 一致`,
      );
    }
    out.surfaceStyle = obj.surfaceStyle;
  }
  if (obj.surfaceMaterial !== undefined) {
    if (
      obj.surfaceMaterial !== "mica" &&
      obj.surfaceMaterial !== "tonal" &&
      obj.surfaceMaterial !== "flat" &&
      obj.surfaceMaterial !== "immersive"
    ) {
      throw new Error("craft.surfaceMaterial 仅允许 mica、tonal、flat 或 immersive");
    }
    out.surfaceMaterial = obj.surfaceMaterial as ThemeSurfaceMaterial;
  }
  if (obj.controlChrome !== undefined) {
    if (obj.controlChrome !== "fluent" && obj.controlChrome !== "md3") {
      throw new Error("craft.controlChrome 仅允许 fluent 或 md3");
    }
    out.controlChrome = obj.controlChrome as ThemeControlChrome;
  }
  if (obj.navChrome !== undefined) {
    if (obj.navChrome !== "rail-compact" && obj.navChrome !== "rail-pill") {
      throw new Error("craft.navChrome 仅允许 rail-compact 或 rail-pill");
    }
    out.navChrome = obj.navChrome as ThemeNavChrome;
  }
  if (obj.borderWidth !== undefined) {
    out.borderWidth = assertFiniteRange(obj.borderWidth, 0, 3, "craft.borderWidth");
  }
  if (obj.controlRadius !== undefined) {
    out.controlRadius = assertFiniteRange(
      obj.controlRadius,
      0,
      9999,
      "craft.controlRadius",
    );
  }
  if (obj.searchRadius !== undefined) {
    out.searchRadius = assertFiniteRange(
      obj.searchRadius,
      0,
      9999,
      "craft.searchRadius",
    );
  }
  if (obj.flyoutRadius !== undefined) {
    out.flyoutRadius = assertFiniteRange(
      obj.flyoutRadius,
      0,
      32,
      "craft.flyoutRadius",
    );
  }
  if (obj.backdropBlur !== undefined) {
    out.backdropBlur = assertFiniteRange(
      obj.backdropBlur,
      0,
      32,
      "craft.backdropBlur",
    );
  }
  if (obj.cardOpacity !== undefined) {
    out.cardOpacity = assertFiniteRange(
      obj.cardOpacity,
      40,
      100,
      "craft.cardOpacity",
    );
  }
  if (obj.specularRimStrength !== undefined) {
    out.specularRimStrength = assertFiniteRange(
      obj.specularRimStrength,
      0,
      100,
      "craft.specularRimStrength",
    );
  }
  if (obj.ambientGlowStrength !== undefined) {
    out.ambientGlowStrength = assertFiniteRange(
      obj.ambientGlowStrength,
      0,
      100,
      "craft.ambientGlowStrength",
    );
  }
  if (obj.progressTrackHeight !== undefined) {
    out.progressTrackHeight = assertFiniteRange(
      obj.progressTrackHeight,
      1,
      16,
      "craft.progressTrackHeight",
    );
  }
  if (obj.headerChrome !== undefined) {
    if (obj.headerChrome !== "elevated" && obj.headerChrome !== "seamless") {
      throw new Error("craft.headerChrome 仅允许 elevated 或 seamless");
    }
    out.headerChrome = obj.headerChrome;
  }
  if (obj.turnLayout !== undefined) {
    if (obj.turnLayout !== "cards" && obj.turnLayout !== "bubble-stream") {
      throw new Error("craft.turnLayout 仅允许 cards 或 bubble-stream");
    }
    out.turnLayout = obj.turnLayout;
  }
  if (obj.settingsLayout !== undefined) {
    if (obj.settingsLayout !== "separated" && obj.settingsLayout !== "grouped") {
      throw new Error("craft.settingsLayout 仅允许 separated 或 grouped");
    }
    out.settingsLayout = obj.settingsLayout;
  }
  if (obj.dialogLayout !== undefined) {
    if (obj.dialogLayout !== "command-bar" && obj.dialogLayout !== "choice-confirm") {
      throw new Error("craft.dialogLayout 仅允许 command-bar 或 choice-confirm");
    }
    out.dialogLayout = obj.dialogLayout as ThemeDialogLayout;
  }
  if (obj.focusRingStyle !== undefined) {
    if (
      obj.focusRingStyle !== "md3-outline" &&
      obj.focusRingStyle !== "fluent-dual-ring"
    ) {
      throw new Error("craft.focusRingStyle 仅允许 md3-outline 或 fluent-dual-ring");
    }
    out.focusRingStyle = obj.focusRingStyle;
  }
  const light = validateCraftModeColors(obj.light, "light");
  if (light) out.light = light;
  const dark = validateCraftModeColors(obj.dark, "dark");
  if (dark) out.dark = dark;
  return { ...defaults, ...out, surfaceStyle: styleId };
}

export function validateShape(raw: unknown): Partial<Md3ShapeScale> | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, "shape");
  assertAllowedKeys(obj, SHAPE_KEYS as ReadonlySet<string>, "shape");
  const out: Partial<Md3ShapeScale> = {};
  for (const [k, v] of Object.entries(obj)) {
    const px = assertSafeString(v, `shape.${k}`, 16);
    if (!PX_VALUE_RE.test(px)) {
      throw new Error(`shape.${k} 必须是 <number>px 格式`);
    }
    out[k as keyof Md3ShapeScale] = px;
  }
  return out;
}

export function validateState(raw: unknown): Partial<Md3StateTokens> | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, "state");
  assertAllowedKeys(obj, STATE_KEYS as ReadonlySet<string>, "state");
  const out: Partial<Md3StateTokens> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k as keyof Md3StateTokens] = assertFiniteRange(v, 0, 0.5, `state.${k}`);
  }
  return out;
}

export function validateElevation(raw: unknown): Partial<Md3ElevationTokens> | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, "elevation");
  assertAllowedKeys(
    obj,
    new Set(["cardLight", "menu", "dialog", "darkAtmospherePercent"]),
    "elevation",
  );
  const out: Partial<Md3ElevationTokens> = {};
  for (const key of ["cardLight", "menu", "dialog"] as const) {
    if (obj[key] !== undefined) {
      out[key] = assertSafeShadow(obj[key], `elevation.${key}`);
    }
  }
  if (obj.darkAtmospherePercent !== undefined) {
    out.darkAtmospherePercent = assertFiniteRange(
      obj.darkAtmospherePercent,
      0,
      40,
      "elevation.darkAtmospherePercent",
    );
  }
  return out;
}

export function validateTypography(raw: unknown): Partial<Md3TypographyTokens> | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, "typography");
  assertAllowedKeys(
    obj,
    new Set([
      "sans",
      "display",
      "mono",
      "bodySizePx",
      "headingWeight",
      "displayWeight",
      "labelWeight",
    ]),
    "typography",
  );
  const out: Partial<Md3TypographyTokens> = {};
  for (const key of ["sans", "display", "mono"] as const) {
    if (obj[key] === undefined) continue;
    const stack = assertSafeString(obj[key], `typography.${key}`, 240);
    if (!ALLOWED_FONT_STACKS.has(stack)) {
      throw new Error(`typography.${key} 仅允许受控系统安全字体栈`);
    }
    out[key] = stack;
  }
  if (obj.bodySizePx !== undefined) {
    out.bodySizePx = assertFiniteRange(obj.bodySizePx, 12, 22, "typography.bodySizePx");
  }
  if (obj.headingWeight !== undefined) {
    out.headingWeight = assertFiniteRange(
      obj.headingWeight,
      400,
      900,
      "typography.headingWeight",
    );
  }
  if (obj.displayWeight !== undefined) {
    out.displayWeight = assertFiniteRange(
      obj.displayWeight,
      400,
      900,
      "typography.displayWeight",
    );
  }
  if (obj.labelWeight !== undefined) {
    out.labelWeight = assertFiniteRange(
      obj.labelWeight,
      400,
      900,
      "typography.labelWeight",
    );
  }
  return out;
}

export function validateLayout(raw: unknown): Partial<Md3LayoutTokens> | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, "layout");
  assertAllowedKeys(obj, LAYOUT_KEYS as ReadonlySet<string>, "layout");
  const bounds: Record<keyof Md3LayoutTokens, [number, number]> = {
    contentWidthPx: [720, 1920],
    sectionGapPx: [8, 80],
    gridGapPx: [8, 48],
    panelRadiusPx: [0, 32],
  };
  const out: Partial<Md3LayoutTokens> = {};
  for (const [k, v] of Object.entries(obj)) {
    const [min, max] = bounds[k as keyof Md3LayoutTokens];
    out[k as keyof Md3LayoutTokens] = assertFiniteRange(v, min, max, `layout.${k}`);
  }
  return out;
}

export function validateMotion(raw: unknown): Md3MotionSeedSpec | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, "motion");
  assertAllowedKeys(
    obj,
    new Set([
      "standardDurationScale",
      "exitEasing",
      "exitFastDuration",
      "exitDefaultDuration",
      "menuExitDistance",
      "menuExitScale",
      "panelExitScale",
      "pageDuration",
      "pageDistance",
      "presets",
    ]),
    "motion",
  );
  const out: Md3MotionSeedSpec = {};
  if (obj.standardDurationScale !== undefined) {
    out.standardDurationScale = assertFiniteRange(
      obj.standardDurationScale,
      0.2,
      2,
      "motion.standardDurationScale",
    );
  }
  if (obj.exitEasing !== undefined) {
    out.exitEasing = assertSafeEasing(obj.exitEasing, "motion.exitEasing");
  }
  if (obj.exitFastDuration !== undefined) {
    out.exitFastDuration = assertFiniteRange(
      obj.exitFastDuration,
      0,
      400,
      "motion.exitFastDuration",
    );
  }
  if (obj.exitDefaultDuration !== undefined) {
    out.exitDefaultDuration = assertFiniteRange(
      obj.exitDefaultDuration,
      0,
      400,
      "motion.exitDefaultDuration",
    );
  }
  if (obj.menuExitDistance !== undefined) {
    out.menuExitDistance = assertFiniteRange(
      obj.menuExitDistance,
      0,
      32,
      "motion.menuExitDistance",
    );
  }
  if (obj.menuExitScale !== undefined) {
    out.menuExitScale = assertFiniteRange(
      obj.menuExitScale,
      0.85,
      1.08,
      "motion.menuExitScale",
    );
  }
  if (obj.panelExitScale !== undefined) {
    out.panelExitScale = assertFiniteRange(
      obj.panelExitScale,
      0.85,
      1.08,
      "motion.panelExitScale",
    );
  }
  if (obj.pageDuration !== undefined) {
    out.pageDuration = assertFiniteRange(
      obj.pageDuration,
      0,
      600,
      "motion.pageDuration",
    );
  }
  if (obj.pageDistance !== undefined) {
    out.pageDistance = assertFiniteRange(
      obj.pageDistance,
      0,
      48,
      "motion.pageDistance",
    );
  }
  if (obj.presets !== undefined) {
    const presetsObj = assertPlainObject(obj.presets, "motion.presets");
    assertAllowedKeys(
      presetsObj,
      MOTION_PRESET_NAMES as ReadonlySet<string>,
      "motion.presets",
    );
    const parsedPresets: Partial<Record<MotionPresetName, MotionPreset>> = {};
    for (const [name, pRaw] of Object.entries(presetsObj)) {
      const pObj = assertPlainObject(pRaw, `motion.presets.${name}`);
      assertAllowedKeys(
        pObj,
        new Set([
          "duration",
          "easing",
          "standardEasing",
          "distance",
          "scale",
          "track",
        ]),
        `motion.presets.${name}`,
      );
      const duration = assertFiniteRange(
        pObj.duration,
        0,
        600,
        `motion.presets.${name}.duration`,
      );
      const easing = assertSafeEasing(
        pObj.easing,
        `motion.presets.${name}.easing`,
      );
      const standardEasing =
        pObj.standardEasing !== undefined
          ? assertSafeEasing(
              pObj.standardEasing,
              `motion.presets.${name}.standardEasing`,
            )
          : undefined;
      const distance = assertFiniteRange(
        pObj.distance,
        0,
        48,
        `motion.presets.${name}.distance`,
      );
      const scale = assertFiniteRange(
        pObj.scale,
        0.85,
        1.08,
        `motion.presets.${name}.scale`,
      );
      parsedPresets[name as MotionPresetName] = {
        duration,
        easing,
        ...(standardEasing ? { standardEasing } : {}),
        distance,
        scale,
        track: pObj.track === "effect" ? "effect" : "spatial",
      };
    }
    out.presets = parsedPresets;
  }
  return out;
}
