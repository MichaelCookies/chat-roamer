import { Hct, argbFromHex } from "@material/material-color-utilities";
import {
  DEFAULT_TYPOGRAPHY_TOKENS,
  FLUENT2_TYPOGRAPHY_TOKENS,
  MD3_COLOR_ROLE_KEYS,
  THEME_CRAFT_COLOR_KEYS,
  compileSchemeAgainstStylePack,
  createStylePackTemplate,
  fallbackStylePack,
  isValidSurfaceStyleId,
  materializeDefaultSchemesForStylePack,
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
  type StyleColorSystemMode,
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

const SAFE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const SAFE_FAMILY_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const HEX_6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX_6_OR_8_RE = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const PX_VALUE_RE = /^\d+(?:\.\d+)?px$/;
const FORBIDDEN_KEYS = new Set([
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
const UNSAFE_CSS_RE =
  /(?:url\s*\(|@import|expression\s*\(|<\s*style|<\s*script|javascript:)/i;

const COLOR_ROLE_SET = new Set<string>(MD3_COLOR_ROLE_KEYS);
const CRAFT_COLOR_SET = new Set<string>(THEME_CRAFT_COLOR_KEYS);

const COLOR_SCHEME_TOP_KEYS = [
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

const STYLE_PACK_TOP_KEYS = [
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

const BUNDLED_SCHEME_KEYS = new Set([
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

const CRAFT_KEYS = new Set([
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

const SHAPE_KEYS = new Set<keyof Md3ShapeScale>([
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

const STATE_KEYS = new Set<keyof Md3StateTokens>([
  "hoverOpacity",
  "focusOpacity",
  "pressedOpacity",
  "disabledOpacity",
]);

const LAYOUT_KEYS = new Set<keyof Md3LayoutTokens>([
  "contentWidthPx",
  "sectionGapPx",
  "gridGapPx",
  "panelRadiusPx",
]);

const MOTION_PRESET_NAMES = new Set<MotionPresetName>([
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

const ALLOWED_FONT_STACKS = new Set([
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

function assertPlainObject(val: unknown, label: string): Record<string, unknown> {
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

function assertAllowedKeys(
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

function assertSafeString(val: unknown, label: string, maxLen = 240): string {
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

function assertFiniteRange(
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

function assertSafeEasing(val: unknown, label: string): string {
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

function assertSafeShadow(val: unknown, label: string): string {
  const s = assertSafeString(val, label, 180);
  if (/[;{}<>]/.test(s)) {
    throw new Error(`${label} 包含非法字符`);
  }
  return s;
}

function validateOverrides(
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

function validateCraftModeColors(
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

function validateCraft(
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

function validateShape(raw: unknown): Partial<Md3ShapeScale> | undefined {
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

function validateState(raw: unknown): Partial<Md3StateTokens> | undefined {
  if (raw === undefined) return undefined;
  const obj = assertPlainObject(raw, "state");
  assertAllowedKeys(obj, STATE_KEYS as ReadonlySet<string>, "state");
  const out: Partial<Md3StateTokens> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k as keyof Md3StateTokens] = assertFiniteRange(v, 0, 0.5, `state.${k}`);
  }
  return out;
}

function validateElevation(raw: unknown): Partial<Md3ElevationTokens> | undefined {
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

function validateTypography(raw: unknown): Partial<Md3TypographyTokens> | undefined {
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

function validateLayout(raw: unknown): Partial<Md3LayoutTokens> | undefined {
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

function validateMotion(raw: unknown): Md3MotionSeedSpec | undefined {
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

function parseColorSeedFields(
  obj: Record<string, unknown>,
  defaultId: string,
  labelPrefix = "",
): Omit<ColorSchemeSeedSpec, "targetStyle"> {
  const prefix = labelPrefix ? `${labelPrefix}.` : "";
  const id = assertSafeString(obj.id ?? defaultId, `${prefix}id`, 64);
  if (!SAFE_ID_RE.test(id) || id === "constructor" || id === "default") {
    throw new Error(`主题 ID "${id}" 格式无效`);
  }
  const name =
    obj.name !== undefined && String(obj.name).trim() !== ""
      ? assertSafeString(obj.name, `${prefix}name`, 64)
      : id;
  const description =
    obj.description !== undefined && String(obj.description).trim() !== ""
      ? assertSafeString(obj.description, `${prefix}description`, 180)
      : "";
  const author =
    obj.author !== undefined
      ? assertSafeString(obj.author, `${prefix}author`, 64)
      : undefined;
  const version =
    obj.version !== undefined
      ? assertSafeString(obj.version, `${prefix}version`, 32)
      : undefined;
  const familyRaw =
    obj.family !== undefined
      ? assertSafeString(obj.family, `${prefix}family`, 32)
      : id;
  if (!SAFE_FAMILY_RE.test(familyRaw)) {
    throw new Error(`${prefix}family "${familyRaw}" 格式无效`);
  }
  const seed = assertSafeString(obj.seed, `${prefix}seed`, 12).toUpperCase();
  if (!HEX_6_RE.test(seed)) {
    throw new Error(`${prefix}seed (${seed}) 必须是 #RRGGBB Hex 颜色`);
  }
  const secondarySeed =
    obj.secondarySeed !== undefined
      ? assertSafeString(obj.secondarySeed, `${prefix}secondarySeed`, 12).toUpperCase()
      : undefined;
  if (secondarySeed && !HEX_6_RE.test(secondarySeed)) {
    throw new Error(
      `${prefix}secondarySeed (${secondarySeed}) 必须是 #RRGGBB Hex 颜色`,
    );
  }
  const tertiarySeed =
    obj.tertiarySeed !== undefined
      ? assertSafeString(obj.tertiarySeed, `${prefix}tertiarySeed`, 12).toUpperCase()
      : undefined;
  if (tertiarySeed && !HEX_6_RE.test(tertiarySeed)) {
    throw new Error(
      `${prefix}tertiarySeed (${tertiarySeed}) 必须是 #RRGGBB Hex 颜色`,
    );
  }
  const chromaBoost =
    obj.chromaBoost !== undefined
      ? assertFiniteRange(obj.chromaBoost, 0.2, 2.5, `${prefix}chromaBoost`)
      : undefined;
  const overrides = validateOverrides(obj.overrides, `${prefix}overrides`.replace(/^\./, ""));

  return {
    id,
    name,
    description,
    family: familyRaw,
    seed,
    ...(secondarySeed ? { secondarySeed } : {}),
    ...(tertiarySeed ? { tertiarySeed } : {}),
    ...(chromaBoost !== undefined ? { chromaBoost } : {}),
    ...(overrides ? { overrides } : {}),
    ...(author ? { author } : {}),
    ...(version ? { version } : {}),
  };
}

function hexTone(hex: string): number {
  const opaqueHex = hex.length === 9 ? hex.slice(0, 7) : hex;
  return Hct.fromInt(argbFromHex(opaqueHex)).tone;
}

/**
 * 基于 HCT Tone 差值校验亮暗两套方案的关键前景/背景可读性对比度。
 */
export function validateThemeReadability(
  themeId: string,
  palette: { light: Md3ColorRoles; dark: Md3ColorRoles },
): void {
  const pairs: Array<{
    fg: Md3ColorRoleKey;
    bg: Md3ColorRoleKey;
    minDelta: number;
  }> = [
    { fg: "on-surface", bg: "surface", minDelta: 45 },
    { fg: "on-primary", bg: "primary", minDelta: 35 },
    { fg: "on-surface-variant", bg: "surface", minDelta: 28 },
  ];

  for (const mode of ["light", "dark"] as const) {
    const roles = palette[mode];
    for (const pair of pairs) {
      const delta = Math.abs(
        hexTone(roles[pair.fg]) - hexTone(roles[pair.bg]),
      );
      if (delta < pair.minDelta) {
        throw new Error(
          `主题 "${themeId}" 在 ${mode} 模式下 ${pair.fg} 与 ${pair.bg} 亮度对比不足（HCT Tone 差 ${delta.toFixed(1)} < ${pair.minDelta}）`,
        );
      }
    }
  }
}

export function compileDeclarativeThemePack(
  raw: unknown,
  options: CompileThemePackOptions = {},
): CompiledDeclarativeThemePack {
  const obj = assertPlainObject(raw, "theme.json");
  if (obj.schemaVersion !== 1) {
    throw new Error("theme.json 仅支持 schemaVersion: 1");
  }
  const kind = obj.kind;
  if (kind !== "color-scheme" && kind !== "style-pack") {
    throw new Error('theme.json 的 kind 仅支持 "color-scheme" 或 "style-pack"');
  }
  const allowedKeys = new Set<string>(
    kind === "style-pack" ? STYLE_PACK_TOP_KEYS : COLOR_SCHEME_TOP_KEYS,
  );
  assertAllowedKeys(obj, allowedKeys, "theme.json");

  const id = assertSafeString(obj.id, "id", 64);
  if (!SAFE_ID_RE.test(id) || id === "constructor" || id === "default") {
    throw new Error(`主题 ID "${id}" 格式无效`);
  }
  if (options.forbidIds?.has(id)) {
    throw new Error(`主题 ID "${id}" 与内置主题冲突，请使用独立标识`);
  }

  const name = assertSafeString(obj.name, "name", 64);
  const description =
    obj.description !== undefined && String(obj.description).trim() !== ""
      ? assertSafeString(obj.description, "description", 180)
      : "";
  const author =
    obj.author !== undefined ? assertSafeString(obj.author, "author", 64) : undefined;
  const version =
    obj.version !== undefined ? assertSafeString(obj.version, "version", 32) : undefined;
  const revision = options.revision ?? 1;
  const origin: ThemePackOrigin = options.origin ?? "user";
  const packId = options.packId ?? id;
  const hasPreview = Boolean(options.hasPreview);

  if (kind === "color-scheme") {
    const rawTarget =
      obj.targetStyle === undefined ||
      obj.targetStyle === "default" ||
      obj.targetStyle === "*"
        ? "default"
        : assertSafeString(obj.targetStyle, "targetStyle", 64);

    if (rawTarget !== "default") {
      if (!isValidSurfaceStyleId(rawTarget)) {
        throw new Error(`targetStyle "${rawTarget}" 格式无效`);
      }
      if (
        options.knownStylePacks &&
        options.knownStylePacks.size > 0 &&
        !options.knownStylePacks.has(rawTarget)
      ) {
        throw new Error(`targetStyle "${rawTarget}" 未在已加载界面风格中注册`);
      }
    }

    const seedSpec = parseColorSeedFields(obj, id);
    const schemeSeed: ColorSchemeSeedSpec = {
      ...seedSpec,
      targetStyle: rawTarget,
      origin,
      packId,
      hasPreview,
      revision,
    };

    const referenceStylePack =
      rawTarget === "default"
        ? options.knownStylePacks?.values().next().value ?? fallbackStylePack
        : options.knownStylePacks?.get(rawTarget) ?? createStylePackTemplate(rawTarget);

    const compiled = compileSchemeAgainstStylePack(
      { ...schemeSeed, targetStyle: rawTarget === "default" ? "default" : rawTarget },
      referenceStylePack,
    );
    validateThemeReadability(compiled.id, compiled.palette);

    return {
      kind: "color-scheme",
      packId,
      themes: rawTarget === "default" ? [compiled] : [compiled],
      ...(rawTarget === "default" ? { universalScheme: schemeSeed } : {}),
    };
  }

  // kind === "style-pack"
  // 支持两种形态：
  // A) 独立注册界面风格包（targetStyle 省略或等于自身 id，可带 schemes 数组、单 seed，或 colorSystem: "default"）
  // B) 依附已有 targetStyle 的局部工艺微调包（targetStyle !== id 且带单 seed）
  const explicitTargetStyle =
    obj.targetStyle !== undefined
      ? assertSafeString(obj.targetStyle, "targetStyle", 64)
      : id;
  if (!isValidSurfaceStyleId(explicitTargetStyle)) {
    throw new Error(`targetStyle "${explicitTargetStyle}" 格式无效`);
  }

  const isStandaloneStylePack = explicitTargetStyle === id;
  const rawColorSystem = obj.colorSystem;
  if (
    rawColorSystem !== undefined &&
    rawColorSystem !== "default" &&
    rawColorSystem !== "custom"
  ) {
    throw new Error('colorSystem 仅允许 "default" 或 "custom"');
  }

  const hasSchemesArray = obj.schemes !== undefined;
  const hasTopSeed = obj.seed !== undefined;
  const colorSystem: StyleColorSystemMode =
    (rawColorSystem as StyleColorSystemMode | undefined) ??
    (hasSchemesArray || hasTopSeed ? "custom" : "default");

  const craft = validateCraft(obj.craft, explicitTargetStyle);
  const shape = validateShape(obj.shape);
  const state = validateState(obj.state);
  const elevation = validateElevation(obj.elevation);
  const typography = validateTypography(obj.typography);
  const layout = validateLayout(obj.layout);
  const motion = validateMotion(obj.motion);

  if (!isStandaloneStylePack) {
    // 依附已有 targetStyle 的单主题工艺预设
    if (
      options.knownStylePacks &&
      options.knownStylePacks.size > 0 &&
      !options.knownStylePacks.has(explicitTargetStyle)
    ) {
      throw new Error(`targetStyle "${explicitTargetStyle}" 未在宿主注册`);
    }
    const basePack =
      options.knownStylePacks?.get(explicitTargetStyle) ??
      createStylePackTemplate(explicitTargetStyle);
    const tempPack: StylePackPackage = {
      ...basePack,
      revision,
      origin,
      craft: { ...basePack.craft, ...(craft ?? {}), surfaceStyle: explicitTargetStyle },
      shape: { ...basePack.shape, ...(shape ?? {}) },
      state: { ...basePack.state, ...(state ?? {}) },
      elevation: { ...basePack.elevation, ...(elevation ?? {}) },
      typography: { ...basePack.typography, ...(typography ?? {}) },
      layout: { ...basePack.layout, ...(layout ?? {}) },
      motion: motion
        ? createStylePackTemplate(explicitTargetStyle, { motion }).motion
        : basePack.motion,
    };
    const seedSpec = parseColorSeedFields(obj, id);
    const compiled = compileSchemeAgainstStylePack(
      {
        ...seedSpec,
        targetStyle: explicitTargetStyle,
        origin,
        packId,
        hasPreview,
        revision,
      },
      tempPack,
    );
    validateThemeReadability(compiled.id, compiled.palette);
    return {
      kind: "style-pack",
      packId,
      themes: [compiled],
    };
  }

  const rawDefaultThemeId =
    obj.defaultScheme !== undefined ? obj.defaultScheme : obj.defaultThemeId;
  if (
    obj.defaultScheme !== undefined &&
    obj.defaultThemeId !== undefined &&
    obj.defaultScheme !== obj.defaultThemeId
  ) {
    throw new Error("defaultScheme 与 defaultThemeId 同时声明时取值必须一致");
  }
  const requestedDefaultThemeId =
    rawDefaultThemeId !== undefined
      ? assertSafeString(rawDefaultThemeId, "defaultScheme", 64)
      : undefined;
  const order =
    obj.order !== undefined
      ? assertFiniteRange(obj.order, -1000, 10000, "order")
      : undefined;

  const stylePack = createStylePackTemplate(id, {
    name,
    description,
    defaultThemeId: requestedDefaultThemeId ?? `${id}-default`,
    colorSystem,
    origin,
    packId,
    hasPreview,
    author,
    version,
    order,
    revision,
    craft,
    shape,
    state,
    elevation,
    typography,
    layout,
    motion,
  });

  const compiledThemes: Md3eThemePackage[] = [];
  if (hasSchemesArray) {
    if (!Array.isArray(obj.schemes) || obj.schemes.length === 0 || obj.schemes.length > 24) {
      throw new Error("style-pack 的 schemes 必须为 1 至 24 项的数组");
    }
    const seenIds = new Set<string>();
    for (const [idx, itemRaw] of obj.schemes.entries()) {
      const itemObj = assertPlainObject(itemRaw, `schemes[${idx}]`);
      assertAllowedKeys(itemObj, BUNDLED_SCHEME_KEYS, `schemes[${idx}]`);
      const seedSpec = parseColorSeedFields(itemObj, `${id}-scheme-${idx + 1}`, `schemes[${idx}]`);
      if (options.forbidIds?.has(seedSpec.id)) {
        throw new Error(`配色 ID "${seedSpec.id}" 与内置主题冲突`);
      }
      if (seenIds.has(seedSpec.id)) {
        throw new Error(`schemes 中存在重复 ID：${seedSpec.id}`);
      }
      seenIds.add(seedSpec.id);
      const compiled = compileSchemeAgainstStylePack(
        {
          ...seedSpec,
          author: seedSpec.author ?? author,
          version: seedSpec.version ?? version,
          targetStyle: id,
          origin,
          packId,
          hasPreview: idx === 0 ? hasPreview : false,
          revision,
        },
        stylePack,
      );
      validateThemeReadability(compiled.id, compiled.palette);
      compiledThemes.push(compiled);
    }
  } else if (hasTopSeed) {
    const seedSpec = parseColorSeedFields(obj, `${id}-primary`);
    const schemeId = seedSpec.id === id ? `${id}-primary` : seedSpec.id;
    const compiled = compileSchemeAgainstStylePack(
      {
        ...seedSpec,
        id: schemeId,
        targetStyle: id,
        origin,
        packId,
        hasPreview,
        revision,
      },
      stylePack,
    );
    validateThemeReadability(compiled.id, compiled.palette);
    compiledThemes.push(compiled);
  } else {
    // colorSystem: "default" 零配色省心模式 — 校验框架预设色板在该风格材质下的可读性
    for (const presetTheme of materializeDefaultSchemesForStylePack(stylePack)) {
      validateThemeReadability(presetTheme.id, presetTheme.palette);
    }
  }

  if (compiledThemes.length > 0) {
    if (
      !requestedDefaultThemeId ||
      !compiledThemes.some((t) => t.id === requestedDefaultThemeId)
    ) {
      stylePack.defaultThemeId = compiledThemes[0].id;
    }
  } else {
    stylePack.defaultThemeId = `${id}-default`;
  }

  return {
    kind: "style-pack",
    packId,
    stylePack,
    themes: compiledThemes,
  };
}

export function compileDeclarativeThemeJson(
  raw: unknown,
  options: CompileThemePackOptions = {},
): Md3eThemePackage {
  const result = compileDeclarativeThemePack(raw, options);
  if (result.themes.length > 0) {
    return result.themes[0];
  }
  if (result.stylePack) {
    const defaults = materializeDefaultSchemesForStylePack(result.stylePack);
    return defaults[0];
  }
  throw new Error("theme.json 未生成任何有效配色主题");
}
