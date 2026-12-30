import { resolveControlTokens, validateCapabilities } from "./theme-ui";
import {
  CRAFT_COLOR_CSS_KEY,
  THEME_COLOR_ROLE_KEYS,
  THEME_CRAFT_COLOR_KEYS,
  validateThemeCapabilities,
  validateTier2TokenPayload,
  DEFAULT_THEME_ICON_SET,
  type ThemeCapabilityAttrs,
} from "./theme-contract";
import type { ThemePackage } from "./theme-types-defaults";
export * from "./theme-types-defaults";
export * from "./theme-palettes";

export function resolveThemeCapabilityAttrs(theme: ThemePackage): ThemeCapabilityAttrs {
  const { craft } = theme;
  const navChrome = craft.navChrome;
  const caps = validateCapabilities(theme.capabilities);
  const attrs: ThemeCapabilityAttrs = {
    "data-icon-set": caps?.iconSet ?? DEFAULT_THEME_ICON_SET,
    "data-loading-indicator": caps?.loadingIndicator ?? "ring",
    "data-point-light": String(caps?.pointLight ?? false),
    "data-menu-indicator": caps?.menuIndicator ?? "bar",
    "data-card-hover": caps?.cardHover ?? "surface",
    "data-nav-chrome": navChrome,
    "data-header-chrome": craft.headerChrome,
    "data-turn-layout": craft.turnLayout,
    "data-settings-layout": craft.settingsLayout,
    "data-dialog-layout": craft.dialogLayout ?? "command-bar",
  };
  validateThemeCapabilities(attrs);
  return attrs;
}

export function deriveUiContractTokens(theme: ThemePackage): {
  shared: Record<string, string>;
  light: Record<string, string>;
  dark: Record<string, string>;
} {
  const controls = resolveControlTokens(theme.ui);
  const navChrome = theme.craft.navChrome;
  const specularPct = Math.max(0, Math.min(100, Number(theme.craft.specularRimStrength ?? 0)));
  const ambientPct = Math.max(0, Math.min(100, Number(theme.craft.ambientGlowStrength ?? 0)));
  return {
    shared: {
      ...controls.shared,
      "--ui-menu-check-display": theme.capabilities?.menuIndicator === "check" ? "inline-flex" : "none",
      "--ui-rail-width": navChrome === "rail-pill" ? "64px" : "52px",
      "--ui-rail-item-radius": navChrome === "rail-pill" ? "var(--sys-shape-full)" : "var(--sys-control-radius)",
      "--ui-rail-indicator-display": navChrome === "rail-pill" ? "none" : "block",
      "--ui-specular-rim":
        theme.ui?.shared["--ui-specular-rim"] ?? (specularPct > 0
          ? `inset 0 1px 0 0 color-mix(in srgb, var(--craft-elevation-highlight) ${specularPct}%, transparent)`
          : controls.shared["--ui-specular-rim"]),
      "--ui-ambient-glow":
        theme.ui?.shared["--ui-ambient-glow"] ?? (ambientPct > 0
          ? `0 8px 28px -8px color-mix(in srgb, var(--sys-primary) ${ambientPct}%, transparent)`
          : controls.shared["--ui-ambient-glow"]),
    },
    light: { ...controls.light },
    dark: { ...controls.dark },
  };
}

function serializeVarMap(map: Readonly<Record<string, string>>): string {
  return Object.entries(map)
    .map(([key, value]) => `${key}:${value};`)
    .join("");
}

export function compileThemeTokenPayload(theme: ThemePackage): {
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
    "--sys-font-display": typography.display,
    "--sys-font-mono": typography.mono,
    "--sys-weight-display": `${typography.displayWeight}`,
    "--sys-weight-label": `${typography.labelWeight}`,
    "--sys-border-width": `${craft.borderWidth}px`,
    "--sys-control-radius": `${craft.controlRadius}px`,
    "--sys-search-radius": `${craft.searchRadius}px`,
    "--sys-flyout-radius": `${craft.flyoutRadius}px`,
    "--sys-backdrop-blur": `${craft.backdropBlur}px`,
    "--sys-card-opacity": `${craft.cardOpacity}%`,
    "--sys-progress-track-height": `${craft.progressTrackHeight}px`,
    "--sys-shape-xs": shape.xs,
    "--sys-shape-sm": shape.sm,
    "--sys-shape-md": shape.md,
    "--sys-shape-lg": shape.lg,
    "--sys-shape-xl": shape.xl,
    "--sys-shape-pill-btn": shape.pillBtn,
    "--sys-shape-full": shape.full,
    "--sys-shape-pressed": shape.pressed,
    "--sys-shape-selected": shape.selected,
    "--sys-state-hover-opacity": `${state.hoverOpacity}`,
    "--sys-state-focus-opacity": `${state.focusOpacity}`,
    "--sys-state-pressed-opacity": `${state.pressedOpacity}`,
    "--sys-state-disabled-opacity": `${state.disabledOpacity}`,
    "--sys-shadow-card-light": elevation.cardLight,
    "--sys-shadow-menu": elevation.menu,
    "--sys-shadow-dialog": elevation.dialog,
    "--sys-motion-spatial-fast": presets.spatialFast.easing,
    "--sys-motion-spatial-fast-duration": `${presets.spatialFast.duration}ms`,
    "--sys-motion-spatial-default": presets.spatialDefault.easing,
    "--sys-motion-spatial-default-duration": `${presets.spatialDefault.duration}ms`,
    "--sys-motion-spatial-slow": presets.spatialSlow.easing,
    "--sys-motion-spatial-slow-duration": `${presets.spatialSlow.duration}ms`,
    "--sys-motion-effect-fast": presets.effectFast.easing,
    "--sys-motion-effect-fast-duration": `${presets.effectFast.duration}ms`,
    "--sys-motion-effect-default": presets.effectDefault.easing,
    "--sys-motion-effect-default-duration": `${presets.effectDefault.duration}ms`,
    "--sys-motion-effect-slow": presets.effectSlow.easing,
    "--sys-motion-effect-slow-duration": `${presets.effectSlow.duration}ms`,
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
    "--sys-motion-page-easing": presets.spatialDefault.easing,
    "--sys-motion-page-duration": `${motion.pageDuration}ms`,
    "--sys-motion-page-distance": `${motion.pageDistance}px`,
    "--sys-motion-exit-easing": motion.exitEasing,
    "--sys-motion-exit-fast-duration": `${motion.exitFastDuration}ms`,
    "--sys-motion-exit-default-duration": `${motion.exitDefaultDuration}ms`,
    ...uiTokens.shared,
  };

  const darkAtmosphere =
    elevation.darkAtmospherePercent > 0
      ? `radial-gradient(ellipse 70% 45% at 62% 44%, color-mix(in srgb, var(--sys-primary) ${elevation.darkAtmospherePercent}%, transparent), transparent 72%)`
      : "none";

  function modeTokens(mode: "light" | "dark"): Record<string, string> {
    const tokens: Record<string, string> = {
      "--sys-menu-surface": craft[mode].menuSurface,
      "--sys-card-selected-border": craft[mode].cardSelectedBorder,
      "--sys-atmosphere-bg": mode === "dark" ? darkAtmosphere : "none",
      ...uiTokens[mode],
    };
    for (const key of THEME_COLOR_ROLE_KEYS) {
      tokens[`--sys-${key}`] = theme.palette[mode][key];
    }
    for (const key of THEME_CRAFT_COLOR_KEYS) tokens[CRAFT_COLOR_CSS_KEY[key]] = craft[mode][key];
    return tokens;
  }

  return { shared, light: modeTokens("light"), dark: modeTokens("dark") };
}

export function compileThemeCss(theme: ThemePackage): string {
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
    `[data-motion-scheme="standard"]{` +
    `--sys-motion-spatial-fast:${presets.spatialFast.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--sys-motion-spatial-fast-duration:${Math.round(presets.spatialFast.duration * scale)}ms;` +
    `--sys-motion-spatial-default:${presets.spatialDefault.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--sys-motion-spatial-default-duration:${Math.round(presets.spatialDefault.duration * scale)}ms;` +
    `--sys-motion-spatial-slow:${presets.spatialSlow.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--sys-motion-spatial-slow-duration:${Math.round(presets.spatialSlow.duration * scale)}ms;` +
    `--sys-shape-pressed:var(--sys-shape-md);` +
    `}`;

  const fallbackBlock =
    `@supports not (animation-timing-function: linear(0, 1)){` +
    `:root{` +
    `--sys-motion-spatial-fast:${presets.spatialFast.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--sys-motion-spatial-default:${presets.spatialDefault.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `--sys-motion-spatial-slow:${presets.spatialSlow.standardEasing ?? "cubic-bezier(0.2, 0, 0, 1)"};` +
    `}}`;

  return `@layer tokens{\n${rootAndLightBlock}\n${darkBlock}\n${standardBlock}\n${fallbackBlock}\n}`;
}
