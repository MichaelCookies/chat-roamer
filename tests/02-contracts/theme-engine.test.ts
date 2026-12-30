import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Hct, argbFromHex } from "@material/material-color-utilities";
import { parseThemeJsoncObject } from "../../core/theme-pack-fs";
import { loadThemeDirectory } from "../../core/theme-loader";
import {
  ALL_DECLARED_CSS_VARS,
  DEFAULT_SURFACE_STYLE,
  DEFAULT_THEME_ID,
  THEME_COLOR_ROLE_KEYS,
  THEME_CRAFT_COLOR_KEYS,
  builtinStylePacks,
  builtinThemes,
  compileThemeCss,
  compileThemeTokenPayload,
  fallbackTheme,
  fallbackStylePack,
  fluentWindowsBlueTheme,
  resolveCounterpartThemeId,
  resolveThemeCapabilityAttrs,
  themesForPack,
  validateCssVarReferences,
} from "../../shared/theme";

const HEX_6_RE = /^#[0-9A-F]{6}$/;
const HARDCODED_COLOR_RE =
  /(#[0-9a-fA-F]{3,8}\b|rgba?\s*\([^)]+\)|hsla?\s*\([^)]+\))/g;

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function hctTone(hex: string): number {
  return Hct.fromInt(argbFromHex(hex)).tone;
}

function hctChroma(hex: string): number {
  return Hct.fromInt(argbFromHex(hex)).chroma;
}

test("framework default baseline uses 'default' ID while themes/ directory packs provide WinUI3 and Material You catalogs", () => {
  // 1. 框架渲染层默认基线：ID 统一为 "default"，不混入主题包目录清单
  assert.equal(DEFAULT_SURFACE_STYLE, "default");
  assert.equal(DEFAULT_THEME_ID, "default");
  assert.equal(builtinStylePacks.length, 1);
  assert.equal(builtinStylePacks[0].id, "default");
  assert.equal(builtinStylePacks[0].origin, "fallback");
  assert.equal(builtinThemes.length, 1);
  assert.equal(builtinThemes[0].id, "default");
  assert.equal(resolveThemeCapabilityAttrs(fallbackTheme)["data-icon-set"], "fluent");
  for (const field of ["surfaceMaterial", "controlChrome", "focusRingStyle"]) assert.ok(!(field in fallbackStylePack.craft));
  assert.equal(fallbackStylePack.craft.dialogLayout, "command-bar");

  // 发行目录可增减；从每份源清单独立核对名称、顺序、配色总数。
  const catalog = loadThemeDirectory(path.resolve("themes"), { origin: "bundled" });
  assert.deepEqual(catalog.errors, []);
  const manifests = fs.readdirSync("themes", { withFileTypes: true })
    .filter(item => item.isDirectory() && fs.existsSync(path.join("themes", item.name, "manifest.json")))
    .map(item => {
      const file = path.join("themes", item.name, "manifest.json");
      return parseThemeJsoncObject(fs.readFileSync(file, "utf8"), file);
    })
    .filter(pack => pack.kind === "style-pack" && !pack.targetStyle)
    .sort((a, b) => Number(a.order) - Number(b.order));
  assert.equal(catalog.stylePacks.length, manifests.length);
  assert.deepEqual(
    catalog.stylePacks.map((p) => p.id),
    manifests.map(pack => pack.id),
  );
  assert.deepEqual(
    catalog.stylePacks.map((p) => p.name),
    manifests.map(pack => pack.name),
  );

  assert.equal(catalog.stylePacks.find(pack => pack.id === "winui3")?.name, "WinUI3");
  assert.equal(catalog.stylePacks.find(pack => pack.id === "material-you")?.name, "Material You");
  const fluentThemes = themesForPack("winui3", catalog.themes);
  const themeIds = themesForPack("material-you", catalog.themes);
  assert.equal(fluentThemes.length, 5);
  assert.equal(themeIds.length, 5);
  assert.equal(catalog.themes.length, manifests.reduce((n, pack) =>
    n + (Array.isArray(pack.schemeOrder) ? pack.schemeOrder.length : themesForPack(String(pack.id), catalog.themes).length), 0));

  assert.equal(
    resolveCounterpartThemeId("emerald", "winui3", catalog.themes, catalog.stylePacks),
    "winui-green",
  );
  assert.equal(
    resolveCounterpartThemeId("winui-orange", "material-you", catalog.themes, catalog.stylePacks),
    "terracotta",
  );
  assert.equal(
    resolveCounterpartThemeId("lapis-azure", "winui3", catalog.themes, catalog.stylePacks),
    "winui-orchid",
  );

  const md3eNames = new Set(themeIds.map((t) => t.name));
  for (const ft of fluentThemes) {
    assert.equal(
      md3eNames.has(ft.name),
      false,
      `Fluent 2 theme "${ft.name}" should not clone MD3E theme names`,
    );
  }

  const indigoTheme = themeIds.find((t) => t.id === "indigo")!;
  assert.ok(indigoTheme);
  assert.equal(resolveThemeCapabilityAttrs(indigoTheme)["data-icon-set"], "md3");
  for (const field of ["surfaceMaterial", "controlChrome", "focusRingStyle"]) assert.ok(!(field in indigoTheme.craft));
  assert.equal(indigoTheme.craft.borderWidth, 0);
  assert.equal(indigoTheme.craft.controlRadius, 9999);
  assert.equal(indigoTheme.craft.headerChrome, "elevated");
  assert.equal(indigoTheme.craft.turnLayout, "cards");
  assert.equal(indigoTheme.craft.settingsLayout, "separated");
  assert.equal(indigoTheme.craft.dialogLayout, "choice-confirm");
  assert.equal(indigoTheme.craft.progressTrackHeight, 10);

  assert.equal(fluentWindowsBlueTheme.seed, "#0078D4");
  assert.equal(fluentWindowsBlueTheme.palette.light.primary, "#0067C0");
  assert.equal(fluentWindowsBlueTheme.palette.dark.primary, "#60CDFF");
  assert.equal(resolveThemeCapabilityAttrs(fluentWindowsBlueTheme)["data-icon-set"], "fluent");
  for (const field of ["surfaceMaterial", "controlChrome", "focusRingStyle"]) assert.ok(!(field in fluentWindowsBlueTheme.craft));
  assert.equal(fluentWindowsBlueTheme.craft.borderWidth, 1);
  assert.equal(fluentWindowsBlueTheme.craft.controlRadius, 4);
  assert.equal(fluentWindowsBlueTheme.craft.searchRadius, 9999);
  assert.equal(fluentWindowsBlueTheme.craft.flyoutRadius, 8);
  assert.equal(fluentWindowsBlueTheme.craft.cardOpacity, 74);
  assert.equal(fluentWindowsBlueTheme.craft.progressTrackHeight, 1);
  assert.equal(fluentWindowsBlueTheme.craft.headerChrome, "seamless");
  assert.equal(fluentWindowsBlueTheme.craft.turnLayout, "bubble-stream");
  assert.equal(fluentWindowsBlueTheme.craft.settingsLayout, "grouped");
  assert.equal(fluentWindowsBlueTheme.craft.dialogLayout, "command-bar");
  assert.equal(fluentWindowsBlueTheme.elevation.cardLight, "none");
  assert.equal(fluentWindowsBlueTheme.motion.presets.effectFast.duration, 83);
  assert.equal(fluentWindowsBlueTheme.motion.presets.effectDefault.duration, 167);
  assert.equal(fluentWindowsBlueTheme.motion.presets.effectSlow.duration, 250);
  assert.equal(fluentWindowsBlueTheme.motion.presets.menu.scale, 1);
  assert.equal(fluentWindowsBlueTheme.motion.presets.menu.distance, 10);
  assert.equal(fluentWindowsBlueTheme.motion.presets.panel.scale, 1.03);
  assert.equal(fluentWindowsBlueTheme.motion.presets.panel.distance, 0);
  assert.equal(fluentWindowsBlueTheme.motion.exitFastDuration, 83);
  assert.equal(fluentWindowsBlueTheme.motion.pageDuration, 250);
  assert.equal(fluentWindowsBlueTheme.motion.pageDistance, 14);
  assert.ok(
    hctChroma(fluentWindowsBlueTheme.palette.light.surface) >= 4 &&
      hctChroma(fluentWindowsBlueTheme.palette.light.surface) <= 10,
    "Fluent 2 light surface should retain subtle Windows 11 Mica wallpaper tint",
  );
  assert.ok(
    hctTone(fluentWindowsBlueTheme.palette.dark.surface) >
      hctTone(indigoTheme.palette.dark.surface),
    "Fluent 2 dark Mica surface should sit near charcoal ~12 rather than ink-black ~6",
  );

  for (const theme of [...builtinThemes, ...catalog.themes]) {
    const css = compileThemeCss(theme);
    assert.ok(css.startsWith("@layer tokens{"));
    assert.ok(css.includes('[data-theme-variant="light"]'));
    assert.ok(css.includes('[data-theme-variant="dark"]'));
    assert.ok(css.includes('[data-motion-scheme="standard"]'));
    assert.ok(css.includes("--sys-border-width:"));
    assert.ok(css.includes("--sys-control-radius:"));
    assert.ok(css.includes("--sys-flyout-radius:"));
    assert.ok(css.includes("--craft-surface-stroke:"));
    assert.ok(css.includes("--craft-control-bottom-stroke:"));

    for (const mode of ["light", "dark"] as const) {
      for (const role of THEME_COLOR_ROLE_KEYS) {
        const hex = theme.palette[mode][role];
        assert.match(
          hex,
          HEX_6_RE,
          `${theme.id}.${mode}.${role} (${hex}) must be strict 6-digit uppercase hex`,
        );
        assert.ok(css.includes(`--sys-${role}:`));
      }
      for (const craftKey of THEME_CRAFT_COLOR_KEYS) {
        const hex = theme.craft[mode][craftKey];
        assert.match(
          hex,
          HEX_6_RE,
          `${theme.id}.craft.${mode}.${craftKey} (${hex}) must be strict 6-digit uppercase hex`,
        );
      }

      const surfDelta = Math.abs(
        hctTone(theme.palette[mode]["on-surface"]) -
          hctTone(theme.palette[mode].surface),
      );
      assert.ok(
        surfDelta >= 60,
        `${theme.id}.${mode} on-surface/surface tone delta (${surfDelta.toFixed(1)}) < 60`,
      );
      const bgDelta = Math.abs(
        hctTone(theme.palette[mode]["on-background"]) -
          hctTone(theme.palette[mode].background),
      );
      assert.ok(
        bgDelta >= 60,
        `${theme.id}.${mode} on-background/background tone delta (${bgDelta.toFixed(1)}) < 60`,
      );
      const priDelta = Math.abs(
        hctTone(theme.palette[mode]["on-primary"]) -
          hctTone(theme.palette[mode].primary),
      );
      assert.ok(
        priDelta >= 35,
        `${theme.id}.${mode} on-primary/primary tone delta (${priDelta.toFixed(1)}) < 35`,
      );
    }
  }
});

test("src CSS & templates reference only declared theme variables, contain zero hardcoded colors, and bind zero hardcoded style-pack IDs", () => {
  const stylesDir = path.resolve("src/styles");
  const srcDir = path.resolve("src");

  const cssFiles = walkFiles(stylesDir, [".css"]);
  const srcFiles = walkFiles(srcDir, [".css", ".vue", ".ts"]);

  const undeclared: string[] = [];
  for (const file of srcFiles) {
    const rel = path.relative(process.cwd(), file);
    const text = fs.readFileSync(file, "utf-8");
    if (file.endsWith(".css") || file.endsWith(".vue")) {
      validateCssVarReferences(rel, text);
      continue;
    }
    const varRefRe = /var\(\s*(--(?:sys|m3|app|craft|ui)-[a-z0-9-]+)\s*[,)]/g;
    let m: RegExpExecArray | null;
    while ((m = varRefRe.exec(text)) !== null) {
      if (!ALL_DECLARED_CSS_VARS.has(m[1])) {
        undeclared.push(`${rel}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual(
    undeclared,
    [],
    `Found undeclared theme CSS variables:\n${undeclared.join("\n")}`,
  );

  const hardcoded: string[] = [];
  for (const file of cssFiles) {
    const text = fs.readFileSync(file, "utf-8");
    assert.ok(
      !text.includes("data-surface-style="),
      `${path.relative(process.cwd(), file)} must bind to orthogonal craft capability attributes rather than hardcoded data-surface-style="<id>"`,
    );
    const lines = text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (line.trim().startsWith("/*")) return;
      const matches = line.match(HARDCODED_COLOR_RE);
      if (matches) {
        hardcoded.push(
          `${path.relative(process.cwd(), file)}:${idx + 1}: ${matches.join(", ")}`,
        );
      }
    });
  }
  assert.deepEqual(
    hardcoded,
    [],
    `Found hardcoded colors in src/styles:\n${hardcoded.join("\n")}`,
  );

  assert.equal(fs.existsSync(path.join(stylesDir, "fluent2.css")), false, "宿主不得保留特定风格样式表");
});

test("Theme HAL 依赖倒置：宿主不再加载特定风格样式表，契约令牌由主题引擎统一下发", () => {
  assert.equal(fs.existsSync(path.resolve("src/styles/fluent2.css")), false);
  const baseCss = fs.readFileSync(path.resolve("src/styles/base.css"), "utf-8");
  validateCssVarReferences("src/styles/base.css", baseCss);
  const compiledTokens = compileThemeCss(fluentWindowsBlueTheme);
  for (const uiToken of [
    "--ui-flyout-bg",
    "--ui-flyout-border-color",
    "--ui-flyout-padding",
    "--ui-flyout-backdrop",
    "--ui-flyout-split-inner-radius",
    "--ui-menu-check-display",
    "--ui-card-bg-lowest",
    "--ui-card-hover-overlay-opacity",
    "--ui-segmented-item-radius",
    "--ui-field-focus-shadow",
  ]) {
    assert.ok(
      compiledTokens.includes(`${uiToken}:`),
      `theme engine compileThemeCss() 缺少 Tier 2 契约令牌输出：${uiToken}`,
    );
  }

  const pickerVue = fs.readFileSync(
    path.resolve("src/components/collab/ModelConfigPicker.vue"),
    "utf-8",
  );
  assert.ok(
    !pickerVue.includes("ui-menu-surface model-grouped-menu"),
    "ModelConfigPicker.vue 外层定位壳 .model-grouped-menu 不得混挂视觉表面类 .ui-menu-surface",
  );
});

test("运行时组件契约只消费 ui 声明，不再从旧 craft 字段推导控件表现", () => {
  const make = (surfaceMaterial: "mica" | "tonal", controlChrome: "fluent" | "md3") =>
    compileThemeTokenPayload({
      ...fallbackTheme,
      craft: {
        ...fallbackTheme.craft,
        ...{ surfaceMaterial, controlChrome },
        specularRimStrength: 0,
        ambientGlowStrength: 0,
      },
      ui: {
        shared: {
          ...fallbackTheme.ui?.shared,
          "--ui-badge-radius": "7px",
          "--ui-field-radius": "9px",
          "--ui-chip-radius": "11px",
        },
        light: { ...fallbackTheme.ui?.light },
        dark: { ...fallbackTheme.ui?.dark },
      },
    });

  const fluent = make("mica", "fluent");
  const material = make("tonal", "md3");
  for (const key of ["--ui-badge-radius", "--ui-field-radius", "--ui-chip-radius"] as const) {
    assert.equal(fluent.shared[key], material.shared[key]);
  }
  assert.equal(fluent.light["--ui-alert-info-bg"], material.light["--ui-alert-info-bg"]);
  assert.equal(fluent.dark["--ui-alert-error-bg"], material.dark["--ui-alert-error-bg"]);
});
