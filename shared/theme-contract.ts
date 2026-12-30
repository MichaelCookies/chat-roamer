export const THEME_ICON_SET_FLUENT = "fluent" as const;
export const THEME_ICON_SET_MD3 = "md3" as const;
export const THEME_ICON_SET_IDS = [THEME_ICON_SET_FLUENT, THEME_ICON_SET_MD3] as const;
export type ThemeIconSetId = (typeof THEME_ICON_SET_IDS)[number];
export const DEFAULT_THEME_ICON_SET: ThemeIconSetId = THEME_ICON_SET_FLUENT;

export const THEME_CAPABILITY_CONTRACT = {
  iconSet: { attr: "data-icon-set", values: THEME_ICON_SET_IDS },
  loadingIndicator: { attr: "data-loading-indicator", values: ["ring", "morph"] },
  pointLight: { attr: "data-point-light", values: ["false", "true"] },
  menuIndicator: { attr: "data-menu-indicator", values: ["bar", "check"] },
  cardHover: { attr: "data-card-hover", values: ["overlay", "surface"] },
  navChrome: { attr: "data-nav-chrome", values: ["rail-compact", "rail-pill"] },
  headerChrome: { attr: "data-header-chrome", values: ["seamless", "elevated"] },
  turnLayout: { attr: "data-turn-layout", values: ["bubble-stream", "cards"] },
  settingsLayout: { attr: "data-settings-layout", values: ["grouped", "separated"] },
  dialogLayout: { attr: "data-dialog-layout", values: ["command-bar", "choice-confirm"] },
} as const;

export type ThemeCapabilityKey = keyof typeof THEME_CAPABILITY_CONTRACT;
export type ThemeCapabilityAttrName = (typeof THEME_CAPABILITY_CONTRACT)[ThemeCapabilityKey]["attr"];
export type ThemeCapabilityAttrs = Record<ThemeCapabilityAttrName, string>;

export const THEME_CAPABILITY_ATTR_MAP: Readonly<Record<ThemeCapabilityAttrName, readonly string[]>> = {
  "data-icon-set": THEME_CAPABILITY_CONTRACT.iconSet.values,
  "data-loading-indicator": THEME_CAPABILITY_CONTRACT.loadingIndicator.values,
  "data-point-light": THEME_CAPABILITY_CONTRACT.pointLight.values,
  "data-menu-indicator": THEME_CAPABILITY_CONTRACT.menuIndicator.values,
  "data-card-hover": THEME_CAPABILITY_CONTRACT.cardHover.values,
  "data-nav-chrome": THEME_CAPABILITY_CONTRACT.navChrome.values,
  "data-header-chrome": THEME_CAPABILITY_CONTRACT.headerChrome.values,
  "data-turn-layout": THEME_CAPABILITY_CONTRACT.turnLayout.values,
  "data-settings-layout": THEME_CAPABILITY_CONTRACT.settingsLayout.values,
  "data-dialog-layout": THEME_CAPABILITY_CONTRACT.dialogLayout.values,
};

export const THEME_COLOR_ROLE_KEYS = [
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

export const THEME_CRAFT_COLOR_KEYS = [
  "surfaceStroke",
  "cardBorder",
  "cardHoverBorder",
  "cardSelectedBorder",
  "controlBorder",
  "controlBottomStroke",
  "elevationHighlight",
  "inputFill",
  "menuSurface",
  "headerSurface",
] as const;

export const CRAFT_COLOR_CSS_KEY: Readonly<Record<(typeof THEME_CRAFT_COLOR_KEYS)[number], string>> = {
  surfaceStroke: "--craft-surface-stroke",
  cardBorder: "--craft-card-border",
  cardHoverBorder: "--craft-card-hover-border",
  cardSelectedBorder: "--craft-card-selected-border",
  controlBorder: "--craft-control-border",
  controlBottomStroke: "--craft-control-bottom-stroke",
  elevationHighlight: "--craft-elevation-highlight",
  inputFill: "--craft-input-fill",
  menuSurface: "--craft-menu-surface",
  headerSurface: "--craft-header-surface",
};

export const SYSTEM_COLOR_KEYS = [
  ...THEME_COLOR_ROLE_KEYS.map(role => `--sys-${role}`),
  "--sys-menu-surface",
  "--sys-card-selected-border",
];

export const TIER2_CORE_SHARED_VARS = [
  "--app-font",
  "--app-body-size",
  "--app-width",
  "--app-section-gap",
  "--app-grid-gap",
  "--app-panel-radius",
  "--app-heading-weight",
  "--sys-font-display",
  "--sys-font-mono",
  "--sys-weight-display",
  "--sys-weight-label",
  "--sys-border-width",
  "--sys-control-radius",
  "--sys-search-radius",
  "--sys-flyout-radius",
  "--sys-backdrop-blur",
  "--sys-card-opacity",
  "--sys-progress-track-height",
  "--sys-shape-xs",
  "--sys-shape-sm",
  "--sys-shape-md",
  "--sys-shape-lg",
  "--sys-shape-xl",
  "--sys-shape-pill-btn",
  "--sys-shape-full",
  "--sys-shape-pressed",
  "--sys-shape-selected",
  "--sys-state-hover-opacity",
  "--sys-state-focus-opacity",
  "--sys-state-pressed-opacity",
  "--sys-state-disabled-opacity",
  "--sys-shadow-card-light",
  "--sys-shadow-menu",
  "--sys-shadow-dialog",
  "--sys-motion-spatial-fast",
  "--sys-motion-spatial-fast-duration",
  "--sys-motion-spatial-default",
  "--sys-motion-spatial-default-duration",
  "--sys-motion-spatial-slow",
  "--sys-motion-spatial-slow-duration",
  "--sys-motion-effect-fast",
  "--sys-motion-effect-fast-duration",
  "--sys-motion-effect-default",
  "--sys-motion-effect-default-duration",
  "--sys-motion-effect-slow",
  "--sys-motion-effect-slow-duration",
  "--sys-motion-menu-easing",
  "--sys-motion-menu-duration",
  "--sys-motion-menu-distance",
  "--sys-motion-menu-scale",
  "--sys-motion-menu-exit-distance",
  "--sys-motion-menu-exit-scale",
  "--sys-motion-panel-easing",
  "--sys-motion-panel-duration",
  "--sys-motion-panel-distance",
  "--sys-motion-panel-scale",
  "--sys-motion-panel-exit-scale",
  "--sys-motion-page-easing",
  "--sys-motion-page-duration",
  "--sys-motion-page-distance",
  "--sys-motion-exit-easing",
  "--sys-motion-exit-fast-duration",
  "--sys-motion-exit-default-duration",
] as const;

export const TIER2_CORE_MODE_VARS = [
  ...SYSTEM_COLOR_KEYS,
  ...THEME_CRAFT_COLOR_KEYS.map((k) => CRAFT_COLOR_CSS_KEY[k]),
  "--sys-atmosphere-bg",
] as const;

export const UI_CONTRACT_SHARED_VARS = [
  "--ui-focus-outline-color",
  "--ui-focus-shadow",
  "--ui-flyout-padding",
  "--ui-flyout-backdrop",
  "--ui-flyout-split-inner-radius",
  "--ui-menu-check-display",
  "--ui-select-trigger-height",
  "--ui-select-trigger-border",
  "--ui-menu-item-min-height",
  "--ui-menu-item-padding",
  "--ui-menu-item-radius",
  "--ui-menu-item-selected-bg",
  "--ui-menu-item-selected-weight",
  "--ui-card-radius-md",
  "--ui-card-radius-lg",
  "--ui-card-radius-xl",
  "--ui-card-hover-overlay-opacity",
  "--ui-card-selected-bg",
  "--ui-card-selected-color",
  "--ui-card-selected-border",
  "--ui-card-selected-shadow",
  "--ui-btn-min-height",
  "--ui-btn-sm-min-height",
  "--ui-dock-btn-height",
  "--ui-btn-sm-padding-x",
  "--ui-btn-fab-radius",
  "--ui-btn-fab-active-radius",
  "--ui-btn-radius",
  "--ui-btn-toolbar-radius",
  "--ui-btn-weight",
  "--ui-btn-filled-border",
  "--ui-btn-filled-border-bottom",
  "--ui-btn-filled-weight",
  "--ui-btn-tonal-bg",
  "--ui-btn-tonal-color",
  "--ui-btn-tonal-border",
  "--ui-btn-tonal-border-bottom",
  "--ui-btn-outlined-bg",
  "--ui-btn-outlined-border",
  "--ui-btn-outlined-border-bottom",
  "--ui-icon-btn-size",
  "--ui-icon-btn-sm-size",
  "--ui-split-gap",
  "--ui-split-height",
  "--ui-split-trailing-width",
  "--ui-split-leading-radius",
  "--ui-split-trailing-radius",
  "--ui-split-inner-hover-radius",
  "--ui-split-inner-active-radius",
  "--ui-badge-radius",
  "--ui-badge-padding-x",
  "--ui-badge-font-size",
  "--ui-badge-weight",
  "--ui-badge-primary-bg",
  "--ui-badge-primary-color",
  "--ui-badge-secondary-bg",
  "--ui-badge-secondary-color",
  "--ui-badge-tertiary-bg",
  "--ui-badge-tertiary-color",
  "--ui-chip-min-height",
  "--ui-chip-padding-x",
  "--ui-chip-radius",
  "--ui-chip-bg",
  "--ui-chip-border-color",
  "--ui-chip-color",
  "--ui-chip-hover-bg",
  "--ui-chip-hover-border-color",
  "--ui-chip-active-bg",
  "--ui-chip-active-color",
  "--ui-chip-active-border-color",
  "--ui-segmented-padding",
  "--ui-segmented-radius",
  "--ui-segmented-border",
  "--ui-segmented-bg",
  "--ui-segmented-item-radius",
  "--ui-segmented-item-sm-radius",
  "--ui-segmented-item-inner-radius",
  "--ui-segmented-item-height",
  "--ui-segmented-item-sm-height",
  "--ui-segmented-item-padding-x",
  "--ui-segmented-item-sm-padding-x",
  "--ui-segmented-item-bg",
  "--ui-segmented-item-hover-bg",
  "--ui-segmented-item-active-color",
  "--ui-segmented-item-active-shadow",
  "--ui-progress-fill-height",
  "--ui-meter-height",
  "--ui-meter-secondary",
  "--ui-progress-gap",
  "--ui-progress-stop-size",
  "--ui-progress-track-bg",
  "--ui-progress-radius",
  "--ui-spinner-size",
  "--ui-spinner-inline-size",
  "--ui-switch-width",
  "--ui-switch-height",
  "--ui-switch-sm-width",
  "--ui-switch-sm-height",
  "--ui-switch-border-width",
  "--ui-switch-bg",
  "--ui-switch-outline",
  "--ui-switch-thumb",
  "--ui-switch-rest-scale",
  "--ui-search-dialog-radius",
  "--ui-search-trigger-bg",
  "--ui-search-trigger-border",
  "--ui-search-trigger-height",
  "--ui-search-trigger-radius",
  "--ui-field-radius",
  "--ui-field-border-color",
  "--ui-field-border-bottom-color",
  "--ui-field-focus-border-color",
  "--ui-field-focus-shadow",
  "--ui-field-stepper-btn-radius",
  "--ui-selectable-radius",
  "--ui-selectable-border-color",
  "--ui-selectable-hover-border-color",
  "--ui-selectable-selected-border-color",
  "--ui-selectable-selected-shadow",
  "--ui-checkbox-size",
  "--ui-checkbox-radius",
  "--ui-checkbox-border-width",
  "--ui-checkbox-border-color",
  "--ui-checkbox-bg",
  "--ui-checkbox-hover-border-color",
  "--ui-checkbox-hover-bg",
  "--ui-checkbox-check-inset",
  "--ui-radio-border-width",
  "--ui-radio-border-color",
  "--ui-radio-bg",
  "--ui-radio-checked-border-width",
  "--ui-radio-checked-bg",
  "--ui-radio-dot-display",
  "--ui-dialog-title-size",
  "--ui-confirm-width",
  "--ui-confirm-border",
  "--ui-confirm-content-padding",
  "--ui-confirm-gap",
  "--ui-confirm-title-size",
  "--ui-confirm-title-weight",
  "--ui-confirm-actions-padding",
  "--ui-confirm-actions-border",
  "--ui-confirm-radius",
  "--ui-dialog-radius",
  "--ui-dialog-border",
  "--ui-dialog-backdrop-bg",
  "--ui-dialog-backdrop-filter",
  "--ui-dialog-actions-padding",
  "--ui-dialog-actions-border-top",
  "--ui-dialog-actions-bg",
  "--ui-disclosure-radius",
  "--ui-disclosure-bg",
  "--ui-alert-radius",
  "--ui-alert-border",
  "--ui-alert-close-radius",
  "--ui-turn-bubble-radius",
  "--ui-turn-bubble-tail-radius",
  "--ui-rail-radius",
  "--ui-rail-gap",
  "--ui-rail-backdrop",
  "--ui-rail-indicator-width",
  "--ui-dock-bar-radius",
  "--ui-dock-bar-end-radius",
  "--ui-dock-bar-gap",
  "--ui-action-backdrop",
  "--ui-action-back-size",
  "--ui-light-size",
  "--ui-light-rim-size",
  "--ui-light-hover-opacity",
  "--ui-light-press-opacity",
  "--ui-rail-width",
  "--ui-rail-item-radius",
  "--ui-rail-indicator-display",
  "--ui-dock-bar-backdrop",
  "--ui-specular-rim",
  "--ui-ambient-glow",
  "--ui-release-inline-close-display",
  "--ui-release-floating-close-display",
  "--ui-release-close-radius",
  "--ui-release-badge-radius",
  "--ui-release-action-height",
  "--ui-release-action-radius",
  "--ui-release-action-bg",
  "--ui-release-action-border",
  "--ui-release-action-border-bottom",
  "--ui-release-action-hover-bg",
  "--ui-release-action-active-bg",
  "--ui-release-action-active-border-bottom",
  "--ui-release-action-active-color",
] as const;

export const UI_CONTRACT_MODE_VARS = [
  "--ui-select-trigger-bg",
  "--ui-flyout-bg",
  "--ui-flyout-border-color",
  "--ui-flyout-border-width",
  "--ui-turn-user-bg",
  "--ui-turn-model-bg",
  "--ui-turn-bubble-bg",
  "--ui-turn-bubble-border",
  "--ui-rail-shadow",
  "--ui-dock-bar-shadow",
  "--ui-action-bg",
  "--ui-action-back-bg",
  "--ui-action-back-hover-bg",
  "--ui-action-shadow",
  "--ui-light-color",
  "--ui-light-rim-color",
  "--ui-rail-bg",
  "--ui-rail-border",
  "--ui-rail-item-active-bg",
  "--ui-rail-item-active-color",
  "--ui-dock-bar-bg",
  "--ui-dock-bar-border",
  "--ui-card-bg",
  "--ui-card-bg-lowest",
  "--ui-card-bg-low",
  "--ui-card-bg-high",
  "--ui-card-bg-highest",
  "--ui-card-border",
  "--ui-card-shadow",
  "--ui-card-hover-bg",
  "--ui-card-hover-border-color",
  "--ui-badge-neutral-bg",
  "--ui-segmented-item-active-bg",
  "--ui-field-bg",
  "--ui-field-focus-bg",
  "--ui-selectable-bg",
  "--ui-selectable-hover-bg",
  "--ui-selectable-selected-bg",
  "--ui-confirm-bg",
  "--ui-confirm-actions-bg",
  "--ui-dialog-bg",
  "--ui-disclosure-border",
  "--ui-alert-info-bg",
  "--ui-alert-info-color",
  "--ui-alert-info-border-color",
  "--ui-alert-info-icon-color",
  "--ui-alert-success-bg",
  "--ui-alert-success-color",
  "--ui-alert-success-border-color",
  "--ui-alert-success-icon-color",
  "--ui-alert-warning-bg",
  "--ui-alert-warning-color",
  "--ui-alert-warning-border-color",
  "--ui-alert-warning-icon-color",
  "--ui-alert-error-bg",
  "--ui-alert-error-color",
  "--ui-alert-error-border-color",
  "--ui-alert-error-icon-color",
] as const;

export type UiContractSharedVarKey = (typeof UI_CONTRACT_SHARED_VARS)[number];
export type UiContractModeVarKey = (typeof UI_CONTRACT_MODE_VARS)[number];

export const UI_CONTRACT_VAR_KEYS: readonly string[] = [
  ...UI_CONTRACT_SHARED_VARS,
  ...UI_CONTRACT_MODE_VARS,
];

export const UI_CONTRACT_VAR_SET: ReadonlySet<string> = new Set(UI_CONTRACT_VAR_KEYS);

export const TIER2_SHARED_VAR_KEYS: readonly string[] = [
  ...TIER2_CORE_SHARED_VARS,
  ...UI_CONTRACT_SHARED_VARS,
];

export const TIER2_MODE_VAR_KEYS: readonly string[] = [
  ...TIER2_CORE_MODE_VARS,
  ...UI_CONTRACT_MODE_VARS,
];

export const ALL_DECLARED_CSS_VARS: ReadonlySet<string> = new Set([
  ...TIER2_SHARED_VAR_KEYS,
  ...TIER2_MODE_VAR_KEYS,
]);

export const ALLOWED_SCOPED_CSS_VARS: ReadonlySet<string> = new Set([
  "--light-x",
  "--light-y",
  "--reading-font-size",
  "--model-card-base-w",
  "--swatch-bg",
  "--swatch-fg",
]);

export type ThemeContractErrorCode =
  | "MISSING_TIER2_TOKEN"
  | "UNDECLARED_TIER2_TOKEN"
  | "UNSAFE_TIER2_TOKEN_VALUE"
  | "INVALID_CAPABILITY_FLAG"
  | "FORBIDDEN_CSS_CONTRACT_REDECLARATION";

export class ThemeContractError extends Error {
  readonly code: ThemeContractErrorCode;

  constructor(code: ThemeContractErrorCode, message: string) {
    super(`[${code}] ${message}`);
    this.name = "ThemeContractError";
    this.code = code;
  }
}

const UNSAFE_TOKEN_VALUE_RE = /(?:url\s*\(|@import|<\s*style|<\s*script|javascript:|[;{}])/i;
const INVALID_RUNTIME_VALUE_RE = /(?:\bundefined\b|NaN)/;
const CSS_VAR_REF_RE = /var\(\s*(--[A-Za-z0-9_-]+)\s*[,)]/g;

function assertTokenMap(
  map: Readonly<Record<string, string>>,
  expectedKeys: readonly string[],
  scope: string,
): void {
  const expectedSet = new Set(expectedKeys);
  for (const key of expectedKeys) {
    if (!(key in map)) {
      throw new ThemeContractError(
        "MISSING_TIER2_TOKEN",
        `主题引擎在 ${scope} 作用域缺少契约令牌：${key}`,
      );
    }
    const raw = map[key];
    if (typeof raw !== "string" || !raw.trim()) {
      throw new ThemeContractError(
        "UNSAFE_TIER2_TOKEN_VALUE",
        `主题引擎在 ${scope} 作用域的令牌 ${key} 为空`,
      );
    }
    if (INVALID_RUNTIME_VALUE_RE.test(raw) || UNSAFE_TOKEN_VALUE_RE.test(raw)) {
      throw new ThemeContractError(
        "UNSAFE_TIER2_TOKEN_VALUE",
        `主题引擎在 ${scope} 作用域的令牌 ${key} 含非法值：${raw}`,
      );
    }
    for (const match of raw.matchAll(CSS_VAR_REF_RE)) {
      const refVar = match[1];
      if (refVar === key) {
        throw new ThemeContractError(
          "UNSAFE_TIER2_TOKEN_VALUE",
          `主题引擎在 ${scope} 作用域的令牌 ${key} 存在自引用循环`,
        );
      }
      if (!ALL_DECLARED_CSS_VARS.has(refVar)) {
        throw new ThemeContractError(
          "UNDECLARED_TIER2_TOKEN",
          `主题引擎在 ${scope} 作用域的令牌 ${key} 引用了未注册变量：${refVar}`,
        );
      }
    }
  }
  for (const key of Object.keys(map)) {
    if (!expectedSet.has(key)) {
      throw new ThemeContractError(
        "UNDECLARED_TIER2_TOKEN",
        `主题引擎在 ${scope} 作用域输出了未登记的令牌：${key}`,
      );
    }
  }
}

export function validateTier2TokenPayload(payload: {
  shared: Readonly<Record<string, string>>;
  light: Readonly<Record<string, string>>;
  dark: Readonly<Record<string, string>>;
}): void {
  assertTokenMap(payload.shared, TIER2_SHARED_VAR_KEYS, "shared");
  assertTokenMap(payload.light, TIER2_MODE_VAR_KEYS, "light");
  assertTokenMap(payload.dark, TIER2_MODE_VAR_KEYS, "dark");
}

export function validateThemeCapabilities(attrs: Readonly<Record<string, string>>): void {
  const expectedEntries = Object.entries(THEME_CAPABILITY_ATTR_MAP);
  const expectedKeys = new Set(expectedEntries.map(([k]) => k));
  for (const [attr, allowed] of expectedEntries) {
    const val = attrs[attr];
    if (!val || !allowed.includes(val)) {
      throw new ThemeContractError(
        "INVALID_CAPABILITY_FLAG",
        `能力标志位 ${attr}="${String(val)}" 非法（允许值：${allowed.join(" | ")}）`,
      );
    }
  }
  for (const key of Object.keys(attrs)) {
    if (!expectedKeys.has(key)) {
      throw new ThemeContractError(
        "INVALID_CAPABILITY_FLAG",
        `检测到未登记的能力标志位：${key}`,
      );
    }
  }
}

export function validateCssVarReferences(
  filePath: string,
  content: string,
  allowedVars?: ReadonlySet<string>,
): void {
  const normalized = filePath.replace(/\\/g, "/");
  const isCss = normalized.endsWith(".css");
  const isVue = normalized.endsWith(".vue");
  if (!isCss && !isVue) return;

  const allowed = allowedVars ?? new Set([...ALL_DECLARED_CSS_VARS, ...ALLOWED_SCOPED_CSS_VARS]);
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\r\n]/g, " "))
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\r\n]/g, " "));

  const styleBlocks = isCss
    ? [stripped]
    : [
        ...Array.from(stripped.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)).map(
          (m) => m[1] ?? "",
        ),
        ...Array.from(stripped.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)).map(
          (m) => m[1] ?? m[2] ?? "",
        ),
      ];
  const redeclCheckSource = styleBlocks.join("\n");

  const redeclRe = /(?:^|[\s;{])(--(?:ui|sys)-[A-Za-z0-9_-]+)\s*:/gm;
  const redeclHit = redeclRe.exec(redeclCheckSource);
  if (redeclHit) {
    throw new ThemeContractError(
      "FORBIDDEN_CSS_CONTRACT_REDECLARATION",
      `${normalized} 禁止在静态样式或内联 style 中私自声明契约令牌 "${redeclHit[1]}"，该令牌须由主题引擎 @layer tokens 唯一下发`,
    );
  }

  for (const match of stripped.matchAll(CSS_VAR_REF_RE)) {
    const varName = match[1];
    if (!allowed.has(varName)) {
      throw new ThemeContractError(
        "UNDECLARED_TIER2_TOKEN",
        `${normalized} 引用了未在 Tier 2 契约注册的变量 "${varName}"`,
      );
    }
  }
}
