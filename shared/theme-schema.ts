import { assertAllowedKeys, assertPlainObject, assertThemeSchemaVersion } from "./theme-fields";
import { adaptLegacyPresentation, readLegacyCraft } from "./theme-legacy-contract";
import { validateCapabilities, validateUi, type ThemeUi } from "./theme-ui";
import { Hct, argbFromHex } from "@material/material-color-utilities";
import {
  compileSchemeAgainstStylePack,
  createStylePackTemplate,
  fallbackStylePack,
  isValidSurfaceStyleId,
  materializeDefaultSchemesForStylePack,
  mergeMotionSystem,
  type ColorSchemeSeedSpec,
  type ThemeColorRoleKey,
  type ThemeColorRoles,
  type ThemePackage,
  type StyleColorSystemMode,
  type StylePackPackage,
  type ThemePackOrigin,
} from "./theme";
import {
  BUNDLED_SCHEME_KEYS,
  COLOR_SCHEME_TOP_KEYS,
  HEX_6_RE,
  SAFE_FAMILY_RE,
  SAFE_ID_RE,
  STYLE_PACK_TOP_KEYS,
  assertFiniteRange,
  assertSafeString,
  validateCraft,
  validateElevation,
  validateLayout,
  validateMotion,
  validateOverrides,
  validateShape,
  validateState,
  validateTypography,
  type CompileThemePackOptions,
  type CompiledDeclarativeThemePack,
} from "./theme-schema-validators";
export type { CompileThemePackOptions, CompiledDeclarativeThemePack };

// 配色来源和生成算法是两个维度；两者都不决定形状、动效或组件外观。
const paletteModes = { fluent: "accent", tonal: "tonal", flat: "flat" } as const;

function upgradeShellTokens(ui: ThemeUi | undefined, craft: NonNullable<ReturnType<typeof validateCraft>>) {
  if (craft.navChrome !== "rail-pill" && craft.headerChrome !== "elevated" && craft.backdropBlur !== 0) return ui;
  const result: ThemeUi = ui ?? { shared: {}, light: {}, dark: {} };
  if (craft.backdropBlur === 0) result.shared["--ui-dock-bar-backdrop"] = "none";
  if (craft.headerChrome === "elevated") {
    result.shared["--ui-action-back-size"] = "40px";
    for (const mode of [result.light, result.dark]) {
      mode["--ui-action-back-bg"] = "var(--sys-surface-container-high)";
      mode["--ui-action-back-hover-bg"] = "var(--sys-surface-container-highest)";
    }
  }
  if (craft.navChrome === "rail-pill") {
    for (const mode of [result.light, result.dark]) {
      mode["--ui-rail-item-active-bg"] = "var(--sys-secondary-container)";
      mode["--ui-rail-item-active-color"] = "var(--sys-on-secondary-container)";
    }
  }
  if (craft.backdropBlur === 0 && craft.borderWidth === 0) {
    result.shared["--ui-dock-bar-radius"] = "var(--sys-shape-lg)";
    result.light["--ui-rail-border"] = result.dark["--ui-rail-border"] = "0";
    result.light["--ui-rail-bg"] = result.light["--ui-dock-bar-bg"] = "var(--sys-surface-container-low)";
    result.dark["--ui-rail-bg"] = result.dark["--ui-dock-bar-bg"] = "var(--sys-surface-container)";
  }
  return result;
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
  palette: { light: ThemeColorRoles; dark: ThemeColorRoles },
): void {
  const pairs: Array<{
    fg: ThemeColorRoleKey;
    bg: ThemeColorRoleKey;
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
  assertThemeSchemaVersion(obj.schemaVersion);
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
    throw new Error(`主题 ID "${id}" 与其他已安装主题冲突，请使用独立标识`);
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
  const hasSchemesArray = obj.schemes !== undefined;
  const hasTopSeed = obj.seed !== undefined;
  const legacy = readLegacyCraft(obj.craft);
  const rawSystem = obj.colorSystem;
  let colorSystem: StyleColorSystemMode = hasSchemesArray || hasTopSeed ? "custom" : "default";
  let paletteMode = legacy.paletteMode;
  if (rawSystem === "default" || rawSystem === "custom") colorSystem = rawSystem;
  else if (typeof rawSystem === "string" && Object.hasOwn(paletteModes, rawSystem)) {
    paletteMode = paletteModes[rawSystem as keyof typeof paletteModes];
  } else if (rawSystem !== undefined) {
    throw new Error("colorSystem 仅允许 default、custom、fluent、tonal 或 flat");
  }

  const ui = validateUi(obj.ui);
  const capabilities = validateCapabilities(obj.capabilities);
  if (obj.schemaVersion < 3 && (capabilities?.loadingIndicator !== undefined ||
      Object.keys(ui?.shared ?? {}).some(key => /^--ui-(?:spinner|progress|meter|switch|search)-/.test(key)))) {
    throw new Error("加载、进度、开关及搜索配置需要格式版本 3。");
  }
  // v3 才可写入导航、停靠栏、阅读流、操作面与光效的样式。老版本只读既有能力。
  const hasShellTokens = ui && [ui.shared, ui.light, ui.dark].some(map =>
    Object.keys(map).some(key => /^--ui-(?:light|action|rail|dock-bar|turn)-/.test(key)),
  );
  if (obj.schemaVersion < 3 && (hasShellTokens || capabilities?.pointLightTargets !== undefined)) {
    throw new Error("此主题包声明的格式版本过低，阅读流、悬浮表面和光效配置需要格式版本 3。");
  }
  // v1 也曾有早期试用包；旧格式只接受当时可用的控件，不自动获得新增令牌的写入权。
  if (obj.schemaVersion === 1) {
    const legacyControl = /^--ui-(?:btn|dock-btn|card|selectable|segmented)-/;
    const hasNewTokens = ui && [ui.shared, ui.light, ui.dark].some(map =>
      Object.keys(map).some(key => !legacyControl.test(key)),
    );
    if (hasNewTokens || capabilities?.menuIndicator !== undefined) {
      throw new Error("此主题包声明的格式版本过低，请使用新版格式重新打包。");
    }
  }
  const craft = validateCraft(legacy.craft, explicitTargetStyle);
  const adapted = adaptLegacyPresentation(legacy, ui, capabilities);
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
      paletteMode: paletteMode ?? basePack.paletteMode,
      ui: adapted.ui ? {
        shared: { ...basePack.ui?.shared, ...adapted.ui.shared },
        light: { ...basePack.ui?.light, ...adapted.ui.light },
        dark: { ...basePack.ui?.dark, ...adapted.ui.dark },
      } : basePack.ui,
      capabilities: { ...basePack.capabilities, ...adapted.capabilities },
      craft: { ...basePack.craft, ...(craft ?? {}), surfaceStyle: explicitTargetStyle },
      shape: { ...basePack.shape, ...(shape ?? {}) },
      state: { ...basePack.state, ...(state ?? {}) },
      elevation: { ...basePack.elevation, ...(elevation ?? {}) },
      typography: { ...basePack.typography, ...(typography ?? {}) },
      layout: { ...basePack.layout, ...(layout ?? {}) },
      motion: motion
        ? mergeMotionSystem(basePack.motion, motion)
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

  // 首次预装后不覆盖旧包；在旧格式入口把布局提示转换为新槽位，运行时不按包名分派。
  const { defaults } = adapted;
  const shellUi = obj.schemaVersion < 3 && craft ? upgradeShellTokens(adapted.ui, craft) : adapted.ui;
  const stylePack = createStylePackTemplate(id, {
    name,
    description,
    defaultThemeId: requestedDefaultThemeId ?? `${id}-default`,
    colorSystem,
    paletteMode,
    origin,
    packId,
    hasPreview,
    author,
    version,
    order,
    revision,
    ui: shellUi,
    capabilities: adapted.capabilities,
    craft: { ...defaults?.craft, ...craft },
    shape: { ...defaults?.shape, ...shape },
    state,
    elevation: { ...defaults?.elevation, ...elevation },
    typography: { ...defaults?.typography, ...typography },
    layout: { ...defaults?.layout, ...layout },
    motion: defaults ? mergeMotionSystem(defaults.motion, motion) : motion,
  });

  const compiledThemes: ThemePackage[] = [];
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
        throw new Error(`配色 ID "${seedSpec.id}" 与其他已安装主题冲突`);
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
): ThemePackage {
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
