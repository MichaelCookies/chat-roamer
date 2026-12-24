export interface ThemeComponentSpec {
  readonly id: string;
  readonly vueComponentName: string;
  readonly category: "action" | "overlay" | "form" | "surface" | "feedback";
  readonly slots: readonly string[];
  readonly variants: Readonly<Record<string, readonly string[]>>;
  readonly tokens: readonly string[];
  readonly uiContractVars?: readonly string[];
}

export type ThemeComponentErrorCode =
  | "UNREGISTERED_UI_COMPONENT"
  | "INVALID_UI_VARIANT"
  | "FORBIDDEN_RAW_HTML_CONTROL"
  | "FORBIDDEN_BUSINESS_STYLE_BLOCK"
  | "FORBIDDEN_UNSTYLED_ESCAPE_HATCH"
  | "FORBIDDEN_RAW_PRIMITIVE_CLASS"
  | "FORBIDDEN_INLINE_HARDCODED_STYLE"
  | "FORBIDDEN_INLINE_SURFACE_CHROME"
  | "FORBIDDEN_RAW_CLICKABLE_ELEMENT"
  | "UNDEFINED_UI_CSS_CLASS"
  | "UNKNOWN_THEME_TOKEN"
  | "REGISTRY_FILE_MISMATCH";

export class ThemeComponentContractError extends Error {
  readonly code: ThemeComponentErrorCode;

  constructor(code: ThemeComponentErrorCode, message: string) {
    super(`[${code}] ${message}`);
    this.name = "ThemeComponentContractError";
    this.code = code;
  }
}

export const FORBIDDEN_BUSINESS_HTML_TAGS = [
  "button",
  "input",
  "textarea",
  "select",
  "dialog",
  "details",
  "progress",
] as const;

export const FORBIDDEN_BUSINESS_PRIMITIVE_CLASSES = [
  "md3e-btn",
  "md3e-btn--filled",
  "md3e-btn--tonal",
  "md3e-btn--outlined",
  "md3e-btn--text",
  "md3e-btn--icon",
  "md3e-icon-trigger",
  "md3e-connected-group",
  "md3e-connected-item",
  "md3e-card",
  "md3e-selectable",
  "md3e-badge",
  "md3e-chip",
  "md3e-switch",
  "md3e-switch-input",
  "md3e-checkbox",
  "md3e-checkbox-input",
  "md3e-radio-row",
  "md3e-progress",
  "md3e-progress-track",
  "md3e-progress-fill",
  "md3e-alert",
  "md3e-dialog",
  "md3e-dialog-surface",
  "md3e-menu-surface",
  "md3e-menu-item",
  "md3e-input",
  "md3e-textarea",
  "md3e-select",
  "md3e-stepper",
  "md3e-spinner",
  "md3e-inline-spinner",
] as const;

const RAW_CLICKABLE_HTML_TAGS = [
  "div",
  "span",
  "a",
  "section",
  "article",
  "li",
  "p",
  "header",
  "footer",
  "aside",
  "label",
] as const;

export const THEME_COMPONENT_REGISTRY = {
  button: {
    id: "button",
    vueComponentName: "UiButton",
    category: "action",
    slots: ["root", "icon", "label"],
    variants: {
      variant: ["filled", "tonal", "outlined", "text", "ghost", "segment", "fab", "bare"],
      size: ["sm", "md"],
      tone: ["primary", "neutral", "danger"],
    },
    tokens: [
      "--m3-primary",
      "--m3-on-primary",
      "--m3-secondary-container",
      "--m3-on-secondary-container",
      "--m3-outline",
      "--m3-error",
      "--m3-shape-pill-btn",
      "--m3-control-radius",
      "--m3-weight-label",
    ],
    uiContractVars: ["--ui-btn-min-height", "--ui-btn-sm-min-height", "--ui-btn-sm-padding-x", "--ui-btn-radius", "--ui-btn-weight", "--ui-btn-filled-border", "--ui-btn-filled-border-bottom", "--ui-btn-filled-weight", "--ui-btn-tonal-bg", "--ui-btn-tonal-color", "--ui-btn-tonal-border", "--ui-btn-tonal-border-bottom", "--ui-btn-outlined-bg", "--ui-btn-outlined-border", "--ui-btn-outlined-border-bottom"],
  },
  "icon-button": {
    id: "icon-button",
    vueComponentName: "UiIconButton",
    category: "action",
    slots: ["root", "icon"],
    variants: {
      variant: ["ghost", "tonal", "outlined", "surface", "bare"],
      size: ["xs", "sm", "md"],
      tone: ["neutral", "primary", "danger"],
    },
    tokens: [
      "--m3-on-surface",
      "--m3-on-surface-variant",
      "--m3-primary",
      "--m3-error",
      "--m3-surface-container-low",
      "--m3-control-radius",
    ],
    uiContractVars: ["--ui-icon-btn-size", "--ui-icon-btn-sm-size"],
  },
  "split-button": {
    id: "split-button",
    vueComponentName: "UiSplitButton",
    category: "action",
    slots: ["root", "leading", "trailing", "chevron"],
    variants: {
      variant: ["filled", "tonal"],
    },
    tokens: [
      "--m3-primary",
      "--m3-on-primary",
      "--m3-secondary-container",
      "--m3-on-secondary-container",
      "--m3-control-radius",
    ],
    uiContractVars: ["--ui-split-gap", "--ui-split-height", "--ui-split-trailing-width", "--ui-split-leading-radius", "--ui-split-trailing-radius", "--ui-split-inner-hover-radius", "--ui-split-inner-active-radius"],
  },
  segmented: {
    id: "segmented",
    vueComponentName: "UiSegmented",
    category: "action",
    slots: ["root", "item", "icon", "label", "count"],
    variants: {
      size: ["sm", "md"],
    },
    tokens: [
      "--m3-secondary-container",
      "--m3-on-secondary-container",
      "--m3-surface-container",
      "--m3-on-surface-variant",
      "--m3-control-radius",
    ],
    uiContractVars: ["--ui-segmented-padding", "--ui-segmented-radius", "--ui-segmented-border", "--ui-segmented-bg", "--ui-segmented-item-radius", "--ui-segmented-item-sm-radius", "--ui-segmented-item-inner-radius", "--ui-segmented-item-height", "--ui-segmented-item-sm-height", "--ui-segmented-item-padding-x", "--ui-segmented-item-sm-padding-x", "--ui-segmented-item-bg", "--ui-segmented-item-hover-bg", "--ui-segmented-item-active-bg", "--ui-segmented-item-active-color", "--ui-segmented-item-active-shadow"],
  },
  flyout: {
    id: "flyout",
    vueComponentName: "UiFlyout",
    category: "overlay",
    slots: ["anchor", "positioner", "surface"],
    variants: {
      direction: ["down", "up"],
      align: ["start", "end", "center"],
    },
    tokens: ["--m3-flyout-radius", "--m3-shadow-menu", "--m3-backdrop-blur"],
    uiContractVars: ["--ui-flyout-bg", "--ui-flyout-border-color", "--ui-flyout-border-width", "--ui-flyout-padding", "--ui-flyout-backdrop", "--ui-flyout-split-inner-radius"],
  },
  "menu-item": {
    id: "menu-item",
    vueComponentName: "UiMenuItem",
    category: "overlay",
    slots: ["root", "indicator", "leading", "label", "meta", "check"],
    variants: {
      state: ["idle", "selected"],
      variant: ["standard", "bare"],
      tone: ["default", "danger"],
    },
    tokens: [
      "--m3-primary",
      "--m3-error",
      "--m3-on-surface",
      "--m3-on-surface-variant",
      "--m3-control-radius",
    ],
    uiContractVars: ["--ui-menu-check-display", "--ui-menu-item-min-height", "--ui-menu-item-padding", "--ui-menu-item-radius", "--ui-menu-item-selected-bg", "--ui-menu-item-selected-weight"],
  },
  select: {
    id: "select",
    vueComponentName: "UiSelect",
    category: "overlay",
    slots: ["root", "trigger", "menu", "option"],
    variants: {
      variant: ["pill", "plain", "field"],
      align: ["left", "right"],
    },
    tokens: [
      "--m3-on-surface",
      "--m3-on-surface-variant",
      "--m3-surface-container-low",
      "--m3-control-radius",
      "--m3-flyout-radius",
      "--m3-shadow-menu",
    ],
    uiContractVars: ["--ui-flyout-bg", "--ui-flyout-border-color", "--ui-flyout-border-width", "--ui-menu-check-display"],
  },
  "nav-item": {
    id: "nav-item",
    vueComponentName: "UiNavItem",
    category: "overlay",
    slots: ["root", "indicator", "leading", "label", "trailing"],
    variants: {
      variant: ["rail", "outline"],
    },
    tokens: [
      "--m3-primary",
      "--m3-on-surface",
      "--m3-on-surface-variant",
      "--m3-control-radius",
    ],
  },
  input: {
    id: "input",
    vueComponentName: "UiInput",
    category: "form",
    slots: ["frame", "prefix", "control", "suffix"],
    variants: {
      variant: ["default", "pill", "bare"],
      size: ["sm", "md"],
    },
    tokens: [
      "--m3-on-surface",
      "--m3-outline-variant",
      "--m3-primary",
      "--m3-control-radius",
      "--craft-input-fill",
      "--craft-control-bottom-stroke",
    ],
    uiContractVars: ["--ui-field-radius", "--ui-field-border-color", "--ui-field-border-bottom-color", "--ui-field-bg", "--ui-field-focus-bg", "--ui-field-focus-border-color", "--ui-field-focus-shadow"],
  },
  "search-input": {
    id: "search-input",
    vueComponentName: "UiSearchInput",
    category: "form",
    slots: ["root", "icon", "control", "clear", "shortcut"],
    variants: {
      variant: ["header", "toolbar", "dialog", "outline"],
    },
    tokens: [
      "--m3-search-radius",
      "--m3-on-surface",
      "--m3-on-surface-variant",
      "--m3-surface-container-low",
      "--craft-input-fill",
    ],
  },
  textarea: {
    id: "textarea",
    vueComponentName: "UiTextarea",
    category: "form",
    slots: ["control"],
    variants: {
      variant: ["default", "bare"],
    },
    tokens: [
      "--m3-on-surface",
      "--m3-outline-variant",
      "--m3-primary",
      "--m3-control-radius",
      "--craft-input-fill",
    ],
    uiContractVars: ["--ui-field-radius", "--ui-field-border-color", "--ui-field-border-bottom-color", "--ui-field-bg", "--ui-field-focus-bg", "--ui-field-focus-border-color", "--ui-field-focus-shadow"],
  },
  switch: {
    id: "switch",
    vueComponentName: "UiSwitch",
    category: "form",
    slots: ["root", "control", "label"],
    variants: {
      size: ["sm", "md"],
    },
    tokens: ["--m3-primary", "--m3-on-primary", "--m3-outline"],
  },
  stepper: {
    id: "stepper",
    vueComponentName: "UiStepper",
    category: "form",
    slots: ["root", "dec", "value", "inc"],
    variants: {
      size: ["sm", "md"],
    },
    tokens: [
      "--m3-on-surface",
      "--m3-surface-container-low",
      "--m3-outline-variant",
      "--m3-control-radius",
    ],
    uiContractVars: ["--ui-field-radius", "--ui-field-border-color", "--ui-field-border-bottom-color", "--ui-field-bg", "--ui-field-stepper-btn-radius"],
  },
  checkbox: {
    id: "checkbox",
    vueComponentName: "UiCheckbox",
    category: "form",
    slots: ["root", "control", "label"],
    variants: {
      size: ["sm", "md"],
    },
    tokens: ["--m3-primary", "--m3-on-primary", "--m3-on-surface", "--m3-on-surface-variant"],
    uiContractVars: ["--ui-checkbox-size", "--ui-checkbox-radius", "--ui-checkbox-border-width", "--ui-checkbox-border-color", "--ui-checkbox-bg", "--ui-checkbox-hover-border-color", "--ui-checkbox-hover-bg", "--ui-checkbox-check-inset"],
  },
  "radio-group": {
    id: "radio-group",
    vueComponentName: "UiRadioGroup",
    category: "form",
    slots: ["root", "row", "control", "label"],
    variants: {},
    tokens: ["--m3-primary", "--m3-on-surface", "--m3-on-surface-variant", "--m3-shape-md"],
    uiContractVars: ["--ui-radio-border-width", "--ui-radio-border-color", "--ui-radio-bg", "--ui-radio-checked-border-width", "--ui-radio-checked-bg", "--ui-radio-dot-display"],
  },
  "file-trigger": {
    id: "file-trigger",
    vueComponentName: "UiFileTrigger",
    category: "form",
    slots: ["root", "control"],
    variants: {},
    tokens: [],
  },
  card: {
    id: "card",
    vueComponentName: "UiCard",
    category: "surface",
    slots: ["root"],
    variants: {
      elevation: ["lowest", "low", "base", "high", "highest", "none"],
      shape: ["md", "lg", "xl"],
    },
    tokens: [
      "--m3-surface-container-lowest",
      "--m3-surface-container-low",
      "--m3-surface-container",
      "--m3-surface-container-high",
      "--m3-surface-container-highest",
      "--m3-border-width",
      "--m3-card-opacity",
      "--craft-card-border",
      "--craft-card-selected-border",
    ],
    uiContractVars: ["--ui-card-bg", "--ui-card-bg-lowest", "--ui-card-bg-low", "--ui-card-bg-high", "--ui-card-bg-highest", "--ui-card-border", "--ui-card-shadow", "--ui-card-radius-md", "--ui-card-radius-lg", "--ui-card-radius-xl", "--ui-card-hover-bg", "--ui-card-hover-border-color", "--ui-card-hover-overlay-opacity", "--ui-card-selected-bg", "--ui-card-selected-color", "--ui-card-selected-border", "--ui-card-selected-shadow", "--ui-selectable-bg", "--ui-selectable-radius", "--ui-selectable-border-color", "--ui-selectable-hover-bg", "--ui-selectable-hover-border-color", "--ui-selectable-selected-bg", "--ui-selectable-selected-border-color", "--ui-selectable-selected-shadow"],
  },
  "setting-group": {
    id: "setting-group",
    vueComponentName: "UiSettingGroup",
    category: "surface",
    slots: ["root"],
    variants: {},
    tokens: ["--m3-outline-variant", "--m3-shape-md"],
  },
  "setting-row": {
    id: "setting-row",
    vueComponentName: "UiSettingRow",
    category: "surface",
    slots: ["root", "info", "title", "desc", "control"],
    variants: {},
    tokens: [
      "--m3-on-surface",
      "--m3-on-surface-variant",
      "--m3-surface-container-low",
      "--m3-outline-variant",
      "--m3-shape-md",
    ],
  },
  disclosure: {
    id: "disclosure",
    vueComponentName: "UiDisclosure",
    category: "surface",
    slots: ["root", "summary", "chevron", "body"],
    variants: {
      variant: ["default", "compact"],
    },
    tokens: [
      "--m3-on-surface",
      "--m3-on-surface-variant",
      "--m3-surface-container-low",
      "--m3-outline-variant",
      "--m3-shape-md",
    ],
    uiContractVars: ["--ui-disclosure-radius", "--ui-disclosure-border", "--ui-disclosure-bg"],
  },
  "code-block": {
    id: "code-block",
    vueComponentName: "UiCodeBlock",
    category: "surface",
    slots: ["root", "header", "pre"],
    variants: {
      variant: ["default", "compact"],
    },
    tokens: [
      "--m3-font-mono",
      "--m3-surface-container-low",
      "--m3-outline-variant",
      "--m3-shape-sm",
    ],
  },
  badge: {
    id: "badge",
    vueComponentName: "UiBadge",
    category: "feedback",
    slots: ["root"],
    variants: {
      tone: ["neutral", "primary", "secondary", "tertiary", "error"],
      shape: ["pill", "soft"],
    },
    tokens: [
      "--app-font",
      "--m3-primary-container",
      "--m3-on-primary-container",
      "--m3-secondary-container",
      "--m3-on-secondary-container",
      "--m3-tertiary-container",
      "--m3-on-tertiary-container",
      "--m3-error-container",
      "--m3-on-error-container",
      "--m3-surface-container",
      "--m3-on-surface-variant",
      "--m3-shape-sm",
      "--m3-shape-full",
    ],
    uiContractVars: ["--ui-badge-radius", "--ui-badge-padding-x", "--ui-badge-font-size", "--ui-badge-weight", "--ui-badge-neutral-bg", "--ui-badge-primary-bg", "--ui-badge-primary-color", "--ui-badge-secondary-bg", "--ui-badge-secondary-color", "--ui-badge-tertiary-bg", "--ui-badge-tertiary-color"],
  },
  chip: {
    id: "chip",
    vueComponentName: "UiChip",
    category: "feedback",
    slots: ["root", "icon", "label", "action"],
    variants: {
      variant: ["filter", "capsule", "ref", "stat", "folder"],
    },
    tokens: [
      "--app-font",
      "--m3-outline-variant",
      "--m3-surface-container-low",
      "--m3-secondary-container",
      "--m3-on-secondary-container",
      "--m3-shape-pill-btn",
    ],
    uiContractVars: ["--ui-chip-min-height", "--ui-chip-padding-x", "--ui-chip-radius", "--ui-chip-bg", "--ui-chip-border-color", "--ui-chip-color", "--ui-chip-hover-bg", "--ui-chip-hover-border-color", "--ui-chip-active-bg", "--ui-chip-active-color", "--ui-chip-active-border-color"],
  },
  progress: {
    id: "progress",
    vueComponentName: "UiProgress",
    category: "feedback",
    slots: ["root", "track", "fill", "stop"],
    variants: {
      tone: ["primary", "secondary", "tertiary"],
    },
    tokens: [
      "--m3-primary",
      "--m3-secondary",
      "--m3-tertiary",
      "--m3-progress-track-height",
    ],
  },
  alert: {
    id: "alert",
    vueComponentName: "UiAlert",
    category: "feedback",
    slots: ["root", "icon", "text", "action", "close"],
    variants: {
      tone: ["info", "success", "warning", "error"],
    },
    tokens: [
      "--m3-surface-container-lowest",
      "--m3-surface-container-low",
      "--m3-surface-container",
      "--m3-surface-container-high",
      "--m3-secondary-container",
      "--m3-on-secondary-container",
      "--m3-error-container",
      "--m3-on-error-container",
      "--m3-on-surface",
      "--m3-info",
      "--m3-success",
      "--m3-warning",
      "--m3-error",
      "--m3-control-radius",
      "--m3-flyout-radius",
      "--m3-shape-md",
      "--m3-shape-full",
    ],
    uiContractVars: [
      "--ui-alert-radius",
      "--ui-alert-border",
      "--ui-alert-close-radius",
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
    ],
  },
  "empty-state": {
    id: "empty-state",
    vueComponentName: "UiEmptyState",
    category: "feedback",
    slots: ["root", "icon", "text", "actions"],
    variants: {
      variant: ["default", "compact", "loading"],
    },
    tokens: ["--m3-on-surface-variant"],
  },
  spinner: {
    id: "spinner",
    vueComponentName: "UiSpinner",
    category: "feedback",
    slots: ["root", "ring"],
    variants: {
      size: ["inline", "default"],
    },
    tokens: ["--m3-primary"],
  },
  dialog: {
    id: "dialog",
    vueComponentName: "UiDialog",
    category: "feedback",
    slots: ["root", "surface", "header", "body", "actions"],
    variants: {
      variant: ["standard", "confirm", "sheet"],
    },
    tokens: [
      "--m3-surface-container-low",
      "--m3-surface-container-high",
      "--m3-flyout-radius",
      "--m3-shadow-dialog",
      "--m3-scrim",
    ],
    uiContractVars: ["--ui-dialog-radius", "--ui-dialog-border", "--ui-dialog-bg", "--ui-dialog-backdrop-bg", "--ui-dialog-backdrop-filter", "--ui-dialog-actions-padding", "--ui-dialog-actions-border-top", "--ui-dialog-actions-bg"],
  },
  toast: {
    id: "toast",
    vueComponentName: "UiToast",
    category: "feedback",
    slots: ["root", "body", "head", "title", "detail", "actions"],
    variants: {
      tone: ["info", "success", "warning", "error"],
    },
    tokens: [
      "--m3-flyout-radius",
      "--m3-shadow-menu",
      "--m3-on-surface",
      "--m3-on-surface-variant",
    ],
  },
  "teaching-tip": {
    id: "teaching-tip",
    vueComponentName: "UiTeachingTip",
    category: "feedback",
    slots: ["positioner", "surface", "tail", "head", "body", "footer"],
    variants: {},
    tokens: [
      "--m3-flyout-radius",
      "--m3-shadow-menu",
      "--m3-on-surface",
      "--m3-on-surface-variant",
    ],
  },
  icon: {
    id: "icon",
    vueComponentName: "UiIcon",
    category: "feedback",
    slots: ["root"],
    variants: {},
    tokens: [],
  },
  avatar: {
    id: "avatar",
    vueComponentName: "UiAvatar",
    category: "feedback",
    slots: ["root"],
    variants: {
      kind: ["plugin", "role", "brand"],
    },
    tokens: ["--m3-primary-container", "--m3-on-primary-container"],
  },
} as const satisfies Record<string, ThemeComponentSpec>;

export type ThemeComponentId = keyof typeof THEME_COMPONENT_REGISTRY;

export function getThemeComponentSpec(id: string): ThemeComponentSpec {
  const spec = (THEME_COMPONENT_REGISTRY as Record<string, ThemeComponentSpec>)[id];
  if (!spec) {
    throw new ThemeComponentContractError(
      "UNREGISTERED_UI_COMPONENT",
      `组件 "${id}" 未在 THEME_COMPONENT_REGISTRY 中注册，禁止绕过主题引擎组件管理模块`,
    );
  }
  return spec;
}

export function resolveUiComponentAttrs(
  id: string,
  variants: Record<string, string | undefined> = {},
): Record<string, string> {
  const spec = getThemeComponentSpec(id);
  const attrs: Record<string, string> = { "data-ui": spec.id };
  for (const [key, value] of Object.entries(variants)) {
    if (value === undefined || value === "") continue;
    const allowed = spec.variants[key];
    if (!allowed || !allowed.includes(value)) {
      throw new ThemeComponentContractError(
        "INVALID_UI_VARIANT",
        `组件 "${spec.id}" 不允许变体 ${key}="${value}"（合法值：${allowed ? allowed.join(" | ") : "无"}）`,
      );
    }
    attrs[`data-ui-${key}`] = value;
  }
  return attrs;
}

export function validateUiDirectoryRegistry(uiFileNames: readonly string[]): void {
  const normalizedFiles = new Set(
    uiFileNames.filter((name) => name.endsWith(".vue")).map((name) => name.replace(/\.vue$/, "")),
  );
  const registeredNames = new Set<string>(
    Object.values(THEME_COMPONENT_REGISTRY).map((spec) => spec.vueComponentName),
  );

  for (const fileName of normalizedFiles) {
    if (!registeredNames.has(fileName)) {
      throw new ThemeComponentContractError(
        "UNREGISTERED_UI_COMPONENT",
        `src/components/ui/${fileName}.vue 未在 THEME_COMPONENT_REGISTRY 注册`,
      );
    }
  }

  for (const regName of registeredNames) {
    if (!normalizedFiles.has(regName)) {
      throw new ThemeComponentContractError(
        "REGISTRY_FILE_MISMATCH",
        `THEME_COMPONENT_REGISTRY 注册了 ${regName}，但缺少 src/components/ui/${regName}.vue`,
      );
    }
  }
}

function extractVueTemplateWithOffset(source: string): { content: string; offset: number } {
  const start = source.indexOf("<template>");
  const end = source.lastIndexOf("</template>");
  if (start < 0 || end < start) return { content: "", offset: 0 };
  const offset = start + "<template>".length;
  // 用等长空白替换注释，保留原始字符偏移以计算精确行号
  const raw = source.slice(offset, end);
  const content = raw.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, " "));
  return { content, offset };
}

function lineNumberAt(fullSource: string, index: number): number {
  return fullSource.slice(0, Math.max(0, index)).split(/\r?\n/).length;
}

const REGISTERED_UI_COMPONENT_NAMES = new Set<string>(
  Object.values(THEME_COMPONENT_REGISTRY).map((spec) => spec.vueComponentName),
);

const HARDCODED_INLINE_STYLE_RE =
  /(#[0-9a-fA-F]{3,8}\b|rgba?\s*\(|hsla?\s*\(|box-shadow\s*:|boxShadow\s*:|backdrop-filter\s*:|backdropFilter\s*:)/i;

const INLINE_SURFACE_CHROME_RE =
  /(?<![A-Za-z0-9_-])(background(?:-color|-image|-clip)?|backgroundColor|backgroundImage|backgroundClip|border(?:-(?:radius|top|bottom|left|right|color|width|style|inline|block|start|end))?|borderRadius|borderTop|borderBottom|borderLeft|borderRight|borderColor|borderWidth|borderStyle|outline(?:-(?:color|width|style|offset))?|outlineColor|outlineWidth|outlineStyle|outlineOffset)\s*:/i;

function stripJsCommentsPreserveLines(src: string): string {
  return src.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (match, strLiteral: string | undefined) =>
      strLiteral !== undefined ? strLiteral : match.replace(/[^\r\n]/g, " "),
  );
}

function extractVueScriptsWithOffset(vueSource: string): Array<{ content: string; offset: number }> {
  const scripts: Array<{ content: string; offset: number }> = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of vueSource.matchAll(re)) {
    const full = match[0];
    const body = match[1] ?? "";
    const openEnd = full.indexOf(">");
    if (openEnd === -1) continue;
    scripts.push({
      content: stripJsCommentsPreserveLines(body),
      offset: (match.index ?? 0) + openEnd + 1,
    });
  }
  return scripts;
}

const PRIMITIVE_CLASS_RE = new RegExp(
  `(?<![A-Za-z0-9_-])(${FORBIDDEN_BUSINESS_PRIMITIVE_CLASSES.join("|")})(?![A-Za-z0-9_-])`,
);

const RAW_CLICKABLE_TAG_SET = new Set<string>(RAW_CLICKABLE_HTML_TAGS);

export function extractDefinedCssClasses(cssSources: readonly string[]): Set<string> {
  const classes = new Set<string>();
  for (const raw of cssSources) {
    const clean = raw.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of clean.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)) {
      classes.add(match[1]);
    }
  }
  return classes;
}

function collectClassLiteralsFromExpression(
  expr: string,
  baseOffset: number,
  fullSource: string,
): Array<{ name: string; line: number }> {
  const out: Array<{ name: string; line: number }> = [];
  const strRe = /'([a-zA-Z][a-zA-Z0-9_ -]*)'|"([a-zA-Z][a-zA-Z0-9_ -]*)"/g;
  for (const match of expr.matchAll(strRe)) {
    const idx = match.index ?? 0;
    const before = expr.slice(Math.max(0, idx - 12), idx);
    // 跳过比较运算右侧的枚举值（例如 variant === 'ref'、size !== 'sm'）
    if (/[!=]==?\s*$/.test(before)) continue;
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (!raw) continue;
    const line = lineNumberAt(fullSource, baseOffset + idx);
    for (const tok of raw.split(/\s+/)) {
      if (tok) out.push({ name: tok, line });
    }
  }
  return out;
}

export function validateUiComponentCssClasses(
  relPath: string,
  vueSource: string,
  definedClasses: ReadonlySet<string>,
): void {
  const normalizedPath = relPath.replace(/\\/g, "/");
  const { content: template, offset } = extractVueTemplateWithOffset(vueSource);
  const missing: Array<{ name: string; line: number }> = [];
  const seen = new Set<string>();

  const record = (name: string, line: number) => {
    if (!definedClasses.has(name) && !seen.has(name)) {
      seen.add(name);
      missing.push({ name, line });
    }
  };

  if (template) {
    const tagRe = /<([A-Za-z][A-Za-z0-9-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
    for (const match of template.matchAll(tagRe)) {
      const attrs = match[2] ?? "";
      const attrBaseOffset = offset + (match.index ?? 0) + match[1].length + 1;

      for (const staticCls of attrs.matchAll(/(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const val = (staticCls[1] ?? staticCls[2] ?? "").trim();
        const line = lineNumberAt(vueSource, attrBaseOffset + (staticCls.index ?? 0));
        for (const tok of val.split(/\s+/)) {
          if (tok) record(tok, line);
        }
      }

      for (const dynCls of attrs.matchAll(/(?:^|\s)(?::|v-bind:)class\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const expr = dynCls[1] ?? dynCls[2] ?? "";
        const exprOffset = attrBaseOffset + (dynCls.index ?? 0);
        for (const item of collectClassLiteralsFromExpression(expr, exprOffset, vueSource)) {
          record(item.name, item.line);
        }
      }
    }
  }

  const computedMatch = /const\s+classes\s*=\s*computed\s*\([\s\S]*?\n\}\);/.exec(vueSource);
  if (computedMatch) {
    for (const item of collectClassLiteralsFromExpression(
      computedMatch[0],
      computedMatch.index,
      vueSource,
    )) {
      record(item.name, item.line);
    }
  }

  if (missing.length === 0) return;
  const details = missing.map((m) => `${normalizedPath}:${m.line} ".${m.name}"`).join("、");
  throw new ThemeComponentContractError(
    "UNDEFINED_UI_CSS_CLASS",
    `受管组件引用了未在 src/styles/*.css 定义的幽灵类名：${details}`,
  );
}

const BARE_VARIANT_COMPONENTS = new Set(["UiButton", "UiIconButton", "UiMenuItem"]);

export function collectVueTemplateViolations(
  relPath: string,
  vueSource: string,
  definedClasses?: ReadonlySet<string>,
): ThemeComponentContractError[] {
  const normalizedPath = relPath.replace(/\\/g, "/");
  if (normalizedPath.startsWith("src/components/ui/")) return [];

  const violations: ThemeComponentContractError[] = [];

  // 1. 禁止业务 .vue 文件自建 <style> 块手搓组件样式
  const strippedComments = vueSource.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\r\n]/g, " "));
  const styleMatch = /<style(?=[\s>/])/i.exec(strippedComments);
  if (styleMatch) {
    violations.push(
      new ThemeComponentContractError(
        "FORBIDDEN_BUSINESS_STYLE_BLOCK",
        `${normalizedPath}:${lineNumberAt(vueSource, styleMatch.index)} 检测到业务文件内建 <style> 块，禁止手搓组件样式`,
      ),
    );
  }

  const { content: template, offset } = extractVueTemplateWithOffset(vueSource);
  if (!template) return violations;

  // 2. 禁止裸 HTML 交互控件标签
  for (const tag of FORBIDDEN_BUSINESS_HTML_TAGS) {
    const re = new RegExp(`<${tag}(?=[\\s>/])`, "gi");
    const match = re.exec(template);
    if (match) {
      const line = lineNumberAt(vueSource, offset + match.index);
      violations.push(
        new ThemeComponentContractError(
          "FORBIDDEN_RAW_HTML_CONTROL",
          `${normalizedPath}:${line} 检测到手搓裸 HTML 控件 <${tag}>，必须改用 src/components/ui/ 纳管的 Ui* 组件`,
        ),
      );
    }
  }

  // 逐个扫描模板开始标签
  const tagRe = /<([A-Za-z][A-Za-z0-9-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  for (const match of template.matchAll(tagRe)) {
    const tagName = match[1];
    const attrs = match[2] ?? "";
    const absPos = offset + (match.index ?? 0);
    const line = lineNumberAt(vueSource, absPos);

    // 3. 禁止使用未在 THEME_COMPONENT_REGISTRY 注册的 <Ui*> 组件
    if (/^Ui[A-Z]/.test(tagName) && !REGISTERED_UI_COMPONENT_NAMES.has(tagName)) {
      violations.push(
        new ThemeComponentContractError(
          "UNREGISTERED_UI_COMPONENT",
          `${normalizedPath}:${line} 使用了未注册组件 <${tagName}>，必须先登记到 THEME_COMPONENT_REGISTRY`,
        ),
      );
    }

    // 4. 禁止在 <Ui*> 上使用 unstyled 逃生舱
    if (/^Ui[A-Z]/.test(tagName) && /(?:^|\s)(?::?unstyled)(?=[\s=/]|$)/.test(attrs)) {
      violations.push(
        new ThemeComponentContractError(
          "FORBIDDEN_UNSTYLED_ESCAPE_HATCH",
          `${normalizedPath}:${line} <${tagName}> 禁止使用 unstyled 逃生舱，请使用已注册的标准变体`,
        ),
      );
    }

    // 5. 禁止业务层直接使用受管原语 CSS 类名（md3e-btn/card/badge/switch...）
    for (const clsMatch of attrs.matchAll(/(?:^|\s)(?::|v-bind:)?class\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const clsValue = clsMatch[1] ?? clsMatch[2] ?? "";
      const hit = PRIMITIVE_CLASS_RE.exec(clsValue);
      if (hit) {
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_RAW_PRIMITIVE_CLASS",
            `${normalizedPath}:${line} <${tagName}> 退回或直接手写了受管原语类名 "${hit[1]}"，请改用对应 Ui* 组件或注册变体`,
          ),
        );
        break;
      }
    }

    // 6. 禁止模板内联硬编码颜色/阴影，以及禁止在业务层用内联 style/:style 手搓卡片/边框/底色/圆角外壳
    for (const stMatch of attrs.matchAll(/(?:^|\s)(?::|v-bind:)?style\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const stValue = stMatch[1] ?? stMatch[2] ?? "";
      const hardcodedHit = HARDCODED_INLINE_STYLE_RE.exec(stValue);
      if (hardcodedHit) {
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_INLINE_HARDCODED_STYLE",
            `${normalizedPath}:${line} <${tagName}> 内联样式包含硬编码视觉值 "${hardcodedHit[1]}"，必须通过主题契约令牌驱动`,
          ),
        );
        break;
      }
      const surfaceHit = INLINE_SURFACE_CHROME_RE.exec(stValue);
      if (surfaceHit) {
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_INLINE_SURFACE_CHROME",
            `${normalizedPath}:${line} <${tagName}> 禁止通过内联 style 手搓表面外壳属性 "${surfaceHit[1]}"，请改用已注册 Ui* 组件（如 UiCard / UiAlert / UiCodeBlock）或 src/styles/*.css 语义类`,
          ),
        );
        break;
      }
    }

    // 7. 禁止小写原生非按钮容器绑定 @click="..."（仅允许纯修饰符冒泡拦截如 @click.stop）
    if (
      RAW_CLICKABLE_TAG_SET.has(tagName) &&
      /(?:^|\s)(?:@click|v-on:click)(?:\.[a-z]+)*\s*=/.test(attrs)
    ) {
      violations.push(
        new ThemeComponentContractError(
          "FORBIDDEN_RAW_CLICKABLE_ELEMENT",
          `${normalizedPath}:${line} 原生标签 <${tagName}> 禁止直接绑定 @click 处理函数，请改用 UiButton / UiIconButton / UiCard 等交互组件`,
        ),
      );
    }
    // 8. 业务层使用 variant="bare" 时必须挂载已在 src/styles/*.css 定义的真实类名
    if (
      BARE_VARIANT_COMPONENTS.has(tagName) &&
      /(?:^|\s)variant\s*=\s*(?:"bare"|'bare')/.test(attrs)
    ) {
      const staticClsMatch = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attrs);
      const firstToken = (staticClsMatch?.[1] ?? staticClsMatch?.[2] ?? "").trim().split(/\s+/)[0] ?? "";
      if (!firstToken) {
        violations.push(
          new ThemeComponentContractError(
            "UNDEFINED_UI_CSS_CLASS",
            `${normalizedPath}:${line} <${tagName} variant="bare"> 未提供任何静态 class，可能导致按钮退化为原生样式`,
          ),
        );
      } else if (definedClasses && !definedClasses.has(firstToken)) {
        violations.push(
          new ThemeComponentContractError(
            "UNDEFINED_UI_CSS_CLASS",
            `${normalizedPath}:${line} <${tagName} variant="bare"> 引用的主类名 ".${firstToken}" 未在 src/styles/*.css 中定义`,
          ),
        );
      }
    }
  }

  // 9. 禁止在 <script> 中拼装表面外壳或硬编码阴影样式再通过 :style 绕过模板门禁
  if (/(?:^|\s)(?::|v-bind:)style\s*=/.test(template)) {
    for (const script of extractVueScriptsWithOffset(vueSource)) {
      const hardcodedHit = HARDCODED_INLINE_STYLE_RE.exec(script.content);
      if (hardcodedHit) {
        const line = lineNumberAt(vueSource, script.offset + hardcodedHit.index);
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_INLINE_HARDCODED_STYLE",
            `${normalizedPath}:${line} 检测到 <script> 拼装硬编码视觉样式 "${hardcodedHit[1]}" 并配合 :style 注入，禁止绕过主题令牌`,
          ),
        );
      }
      const surfaceHit = INLINE_SURFACE_CHROME_RE.exec(script.content);
      if (surfaceHit) {
        const line = lineNumberAt(vueSource, script.offset + surfaceHit.index);
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_INLINE_SURFACE_CHROME",
            `${normalizedPath}:${line} 检测到 <script> 拼装内联表面外壳属性 "${surfaceHit[1]}" 并配合 :style 注入，禁止绕过 Ui* 组件与样式表`,
          ),
        );
      }
    }
  }

  return violations;
}

export function validateVueTemplateGovernance(
  relPath: string,
  vueSource: string,
  definedClasses?: ReadonlySet<string>,
): void {
  const violations = collectVueTemplateViolations(relPath, vueSource, definedClasses);
  if (violations.length === 0) return;
  if (violations.length === 1) throw violations[0];
  throw new ThemeComponentContractError(
    violations[0].code,
    `发现 ${violations.length} 处组件治理违规:\n${violations.map((v) => `  - ${v.message}`).join("\n")}`,
  );
}
