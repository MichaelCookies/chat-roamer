import { resolveControlTokens, validateCapabilities } from "./theme-ui";
import {
  CRAFT_COLOR_CSS_KEY,
  MD3_COLOR_ROLE_KEYS,
  SYSTEM_SHARED_ROLES,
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
  const caps = validateCapabilities(theme.capabilities);
  const attrs: ThemeCapabilityAttrs = {
    "data-point-light": String(caps?.pointLight ?? false),
    "data-menu-indicator": caps?.menuIndicator ?? "bar",
    "data-card-hover": caps?.cardHover ?? "surface",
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
  const controls = resolveControlTokens(theme.ui);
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
    "--ui-menu-check-display": theme.capabilities?.menuIndicator === "check" ? "inline-flex" : "none",
    ...controls.shared,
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
    ...controls.light,
    "--ui-badge-neutral-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 6%, transparent)"
      : "var(--m3-surface-container)",
    "--ui-field-bg": isFluent
      ? "color-mix(in srgb, var(--craft-input-fill) 86%, transparent)"
      : "var(--m3-surface-container-low)",
    "--ui-field-focus-bg": isFluent ? "var(--craft-input-fill)" : "var(--m3-surface-container-low)",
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
    ...controls.dark,
    "--ui-badge-neutral-bg": isFluent
      ? "color-mix(in srgb, var(--m3-on-surface) 6%, transparent)"
      : "var(--m3-surface-container-highest)",
    "--ui-field-bg": isFluent
      ? "color-mix(in srgb, var(--craft-input-fill) 86%, transparent)"
      : "var(--m3-surface-container)",
    "--ui-field-focus-bg": isFluent ? "var(--craft-input-fill)" : "var(--m3-surface-container)",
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
    "--sys-weight-label": `${typography.labelWeight}`,
    "--sys-border-width": `${craft.borderWidth}px`,
    "--sys-control-radius": `${craft.controlRadius}px`,
    "--m3-search-radius": `${craft.searchRadius}px`,
    "--sys-flyout-radius": `${craft.flyoutRadius}px`,
    "--sys-backdrop-blur": `${craft.backdropBlur}px`,
    "--sys-card-opacity": `${craft.cardOpacity}%`,
    "--m3-progress-track-height": `${craft.progressTrackHeight}px`,
    "--sys-shape-xs": shape.xs,
    "--sys-shape-sm": shape.sm,
    "--sys-shape-md": shape.md,
    "--sys-shape-lg": shape.lg,
    "--sys-shape-xl": shape.xl,
    "--sys-shape-pill-btn": shape.pillBtn,
    "--sys-shape-full": shape.full,
    "--m3-shape-pressed": shape.pressed,
    "--m3-shape-selected": shape.selected,
    "--sys-state-hover-opacity": `${state.hoverOpacity}`,
    "--sys-state-focus-opacity": `${state.focusOpacity}`,
    "--sys-state-pressed-opacity": `${state.pressedOpacity}`,
    "--m3-state-disabled-opacity": `${state.disabledOpacity}`,
    "--m3-shadow-card-light": elevation.cardLight,
    "--sys-shadow-menu": elevation.menu,
    "--sys-shadow-dialog": elevation.dialog,
    "--m3-motion-spatial-fast": presets.spatialFast.easing,
    "--m3-motion-spatial-fast-duration": `${presets.spatialFast.duration}ms`,
    "--sys-motion-spatial-default": presets.spatialDefault.easing,
    "--sys-motion-spatial-default-duration": `${presets.spatialDefault.duration}ms`,
    "--m3-motion-spatial-slow": presets.spatialSlow.easing,
    "--m3-motion-spatial-slow-duration": `${presets.spatialSlow.duration}ms`,
    "--sys-motion-effect-fast": presets.effectFast.easing,
    "--sys-motion-effect-fast-duration": `${presets.effectFast.duration}ms`,
    "--sys-motion-effect-default": presets.effectDefault.easing,
    "--sys-motion-effect-default-duration": `${presets.effectDefault.duration}ms`,
    "--m3-motion-effect-slow": presets.effectSlow.easing,
    "--m3-motion-effect-slow-duration": `${presets.effectSlow.duration}ms`,
    "--sys-motion-menu-easing": presets.menu.easing,
    "--sys-motion-menu-duration": `${presets.menu.duration}ms`,
    "--sys-motion-menu-distance": `${presets.menu.distance}px`,
    "--sys-motion-menu-scale": `${presets.menu.scale}`,
    "--sys-motion-menu-exit-distance": `${motion.menuExitDistance}px`,
    "--sys-motion-menu-exit-scale": `${motion.menuExitScale}`,
    "--sys-motion-panel-easing": presets.panel.easing,
    "--sys-motion-panel-duration": `${presets.panel.duration}ms`,
    "--sys-motion-panel-distance": `${presets.panel.distance}px`,
    "--sys-motion-panel-scale": `${presets.panel.scale}`,
    "--sys-motion-panel-exit-scale": `${motion.panelExitScale}`,
    "--m3-motion-page-easing": presets.spatialDefault.easing,
    "--m3-motion-page-duration": `${motion.pageDuration}ms`,
    "--m3-motion-page-distance": `${motion.pageDistance}px`,
    "--sys-motion-exit-easing": motion.exitEasing,
    "--sys-motion-exit-fast-duration": `${motion.exitFastDuration}ms`,
    "--sys-motion-exit-default-duration": `${motion.exitDefaultDuration}ms`,
    ...uiTokens.shared,
  };

  for (const role of SYSTEM_SHARED_ROLES) {
    shared[`--m3-${role}`] = shared[`--sys-${role}`];
  }

  const darkAtmosphere =
    elevation.darkAtmospherePercent > 0
      ? `radial-gradient(ellipse 70% 45% at 62% 44%, color-mix(in srgb, var(--m3-primary) ${elevation.darkAtmospherePercent}%, transparent), transparent 72%)`
      : "none";

  function modeTokens(mode: "light" | "dark"): Record<string, string> {
    const tokens: Record<string, string> = {
      "--sys-menu-surface": craft[mode].menuSurface,
      "--sys-card-selected-border": craft[mode].cardSelectedBorder,
      "--m3-atmosphere-bg": mode === "dark" ? darkAtmosphere : "none",
      ...uiTokens[mode],
    };
    for (const key of MD3_COLOR_ROLE_KEYS) {
      tokens[`--sys-${key}`] = theme.palette[mode][key];
      tokens[`--m3-${key}`] = theme.palette[mode][key];
    }
    for (const key of THEME_CRAFT_COLOR_KEYS) tokens[CRAFT_COLOR_CSS_KEY[key]] = craft[mode][key];
    return tokens;
  }

  return { shared, light: modeTokens("light"), dark: modeTokens("dark") };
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
    `--sys-motion-spatial-default:${presets.spatialDefault.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--m3-motion-spatial-default:var(--sys-motion-spatial-default);` +
    `--sys-motion-spatial-default-duration:${Math.round(presets.spatialDefault.duration * scale)}ms;` +
    `--m3-motion-spatial-default-duration:var(--sys-motion-spatial-default-duration);` +
    `--m3-motion-spatial-slow:${presets.spatialSlow.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--m3-motion-spatial-slow-duration:${Math.round(presets.spatialSlow.duration * scale)}ms;` +
    `--m3-shape-pressed:var(--m3-shape-md);` +
    `}`;

  const fallbackBlock =
    `@supports not (animation-timing-function: linear(0, 1)){` +
    `:root{` +
    `--m3-motion-spatial-fast:${presets.spatialFast.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--sys-motion-spatial-default:${presets.spatialDefault.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--m3-motion-spatial-default:var(--sys-motion-spatial-default);` +
    `--m3-motion-spatial-slow:${presets.spatialSlow.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `}}`;

  return `@layer tokens{\n${rootAndLightBlock}\n${darkBlock}\n${standardBlock}\n${fallbackBlock}\n}`;
}
