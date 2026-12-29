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
  | "REGISTRY_FILE_MISMATCH"
  | "FORBIDDEN_DOCK_BORDERED_SECONDARY"
  | "DUPLICATE_DOCK_PRIMARY_CTA"
  | "DOCK_HEIGHT_MISMATCH";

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
  "ui-btn",
  "ui-btn--filled",
  "ui-btn--tonal",
  "ui-btn--outlined",
  "ui-btn--text",
  "ui-btn--fab",
  "ui-btn--icon",
  "md3e-icon-trigger",
  "ui-segmented",
  "ui-segmented-item",
  "ui-card",
  "ui-selectable",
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
  "ui-dialog",
  "ui-dialog-surface",
  "ui-menu-surface",
  "ui-menu-item",
  "md3e-input",
  "md3e-textarea",
  "md3e-select",
  "md3e-stepper",
  "md3e-spinner",
  "md3e-inline-spinner",
] as const;

export const RAW_CLICKABLE_HTML_TAGS = [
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
      "--sys-primary",
      "--sys-on-primary",
      "--sys-secondary-container",
      "--sys-on-secondary-container",
      "--sys-outline",
      "--sys-error",
      "--sys-shape-pill-btn",
      "--sys-control-radius",
      "--sys-weight-label",
    ],
    uiContractVars: ["--ui-btn-min-height", "--ui-btn-sm-min-height", "--ui-dock-btn-height", "--ui-btn-fab-radius", "--ui-btn-fab-active-radius", "--ui-btn-sm-padding-x", "--ui-btn-radius", "--ui-btn-toolbar-radius", "--ui-btn-weight", "--ui-btn-filled-border", "--ui-btn-filled-border-bottom", "--ui-btn-filled-weight", "--ui-btn-tonal-bg", "--ui-btn-tonal-color", "--ui-btn-tonal-border", "--ui-btn-tonal-border-bottom", "--ui-btn-outlined-bg", "--ui-btn-outlined-border", "--ui-btn-outlined-border-bottom"],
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
      "--sys-secondary-container",
      "--sys-on-secondary-container",
      "--sys-surface-container",
      "--sys-on-surface-variant",
      "--sys-control-radius",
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
    tokens: ["--sys-flyout-radius", "--sys-shadow-menu", "--sys-backdrop-blur"],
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
      "--sys-primary",
      "--sys-error",
      "--sys-on-surface",
      "--sys-on-surface-variant",
      "--sys-control-radius",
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
      "--sys-on-surface",
      "--sys-on-surface-variant",
      "--sys-surface-container-low",
      "--sys-control-radius",
      "--sys-flyout-radius",
      "--sys-shadow-menu",
    ],
    uiContractVars: [
      "--ui-select-trigger-height", "--ui-select-trigger-border", "--ui-select-trigger-bg",
      "--ui-flyout-bg", "--ui-flyout-border-color", "--ui-flyout-border-width", "--ui-flyout-padding",
      "--ui-flyout-backdrop", "--ui-menu-check-display",
    ],
  },
  "nav-item": {
    id: "nav-item",
    vueComponentName: "UiNavItem",
    category: "overlay",
    slots: ["root", "indicator", "leading", "label", "trailing"],
    variants: {
      variant: ["rail", "outline", "icon"],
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
      "--sys-surface-container-lowest",
      "--sys-surface-container-low",
      "--sys-surface-container",
      "--sys-surface-container-high",
      "--sys-surface-container-highest",
      "--sys-border-width",
      "--sys-card-opacity",
      "--sys-card-selected-border",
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
      "--sys-surface-container-low",
      "--sys-surface-container-high",
      "--sys-flyout-radius",
      "--sys-shadow-dialog",
      "--sys-scrim",
    ],
    uiContractVars: [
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
      "--ui-confirm-bg",
      "--ui-confirm-actions-bg",
      "--ui-dialog-radius", "--ui-dialog-border", "--ui-dialog-bg",
      "--ui-dialog-backdrop-bg", "--ui-dialog-backdrop-filter", "--ui-dialog-actions-padding",
      "--ui-dialog-actions-border-top", "--ui-dialog-actions-bg",
    ],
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
