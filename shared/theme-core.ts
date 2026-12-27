import {
  CRAFT_COLOR_CSS_KEY,
  MD3_COLOR_ROLE_KEYS,
  THEME_CRAFT_COLOR_KEYS,
  validateThemeCapabilities,
  validateTier2TokenPayload,
  type ThemeCapabilityAttrs,
} from "./theme-contract";
import type { Md3eThemePackage } from "./theme-types-defaults";
export * from "./theme-types-defaults";
export * from "./theme-palettes";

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
    "--ui-dock-btn-height": isFluent ? "34px" : "36px",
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
