import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { buildThemePacksSync, loadThemeDirectory, ThemePackLoader } from "../../core/theme-loader";
import { ThemeInstaller } from "../../core/theme-installer";
import { parseThemeJsoncObject } from "../../core/theme-pack-fs";
import {
  compileThemeCss, compileThemeTokenPayload, fallbackTheme, resolveThemeCapabilityAttrs,
  resolveThemePackage, validateCssVarReferences, validateTier2TokenPayload,
} from "../../shared/theme";
import { compileDeclarativeThemePack } from "../../shared/theme-schema";

const fixtures = "tests/support/neutral-themes";
const sample = `${fixtures}/paper-ink`;
const read = (file: string) => parseThemeJsoncObject(fs.readFileSync(file, "utf8"), file);
const manifest = read(`${sample}/manifest.json`);
const scheme = read(`${sample}/schemes/indigo.json`);
const style = read(`${sample}/style.json`);
const samplePack = { ...manifest, ...style, schemes: [scheme] };
const bundled = loadThemeDirectory("themes", { origin: "bundled" });

function isMap(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function scratch(t: TestContext) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "roamer-theme-test-"));
  t.after(() => {
    const actual = fs.realpathSync(root);
    assert.equal(path.dirname(actual), parent);
    assert.equal(actual, root);
    fs.rmSync(root, { recursive: true, force: true });
    assert.ok(!fs.existsSync(root));
  });
  return root;
}

function rebuild(root: string) {
  const { outFile } = buildThemePacksSync({ rootDir: root });
  const result = new ThemePackLoader({
    dataDir: fs.mkdtempSync(path.join(root, "new-install-")), bundledThemesDir: path.dirname(outFile), strictBundled: true,
  }).loadAll();
  assert.deepEqual(result.errors, []);
  return result;
}

function assertSampleTokens(theme: typeof fallbackTheme) {
  const { shared, light, dark } = compileThemeTokenPayload(theme);
  assert.equal(shared["--ui-btn-radius"], "7px");
  assert.equal(shared["--ui-card-radius-xl"], "13px");
  assert.equal(shared["--ui-segmented-radius"], "11px");
  assert.equal(light["--ui-card-bg"].toUpperCase(), "#FCFAF6");
  assert.equal(dark["--ui-card-bg"].toUpperCase(), "#202329");
  assert.match(compileThemeCss(theme), /--ui-btn-radius:\s*7px\s*[;}]/);
}

test("存量包：独立风格包自己声明三组 ui 映射与能力", () => {
  assert.deepEqual(bundled.errors, []);
  const issues: string[] = [];
  for (const { id } of bundled.stylePacks) {
    const dir = `themes/${id}`;
    const pack = read(`${dir}/manifest.json`);
    const raw = read(`${dir}/style.json`);
    if (pack.id !== id || pack.kind !== "style-pack") issues.push(`${id}: 清单不匹配`);
    for (const scope of ["shared", "light", "dark"]) {
      const map = isMap(raw.ui) ? raw.ui[scope] : null;
      if (!isMap(map) || !Object.keys(map).length) issues.push(`${id}: 缺少 ui.${scope} 声明`);
    }
    if (!isMap(raw.capabilities)) issues.push(`${id}: 缺少 capabilities`);
  }
  if (issues.length) assert.fail(issues.join("\n"));
});

test("全站退出条件：存量风格包不再通过整套风格枚举分派未迁移的组件", () => {
  assert.deepEqual(bundled.errors, []);
  const issues: string[] = [];
  for (const { id } of bundled.stylePacks) {
    const raw = read(`themes/${id}/style.json`);
    if (isMap(raw.craft) && ("controlChrome" in raw.craft || "surfaceMaterial" in raw.craft)) {
      issues.push(`${id}: 仍使用整套风格枚举`);
    }
  }
  if (issues.length) assert.fail(issues.join("\n"));
});

test("产品基线：没有可选包时，完整令牌、交互属性及动效须与正式 WinUI3 默认蓝一致", () => {
  const blue = bundled.themes.find(t => t.id === "winui-blue");
  assert.ok(blue);
  assert.equal(blue.palette.light.primary, "#0067C0");
  assert.equal(blue.palette.dark.primary, "#60CDFF");
  assert.equal(fallbackTheme.origin, "fallback");
  const actual = compileThemeTokenPayload(fallbackTheme);
  const reference = compileThemeTokenPayload(blue);
  for (const scope of ["shared", "light", "dark"] as const) {
    const keys = new Set([...Object.keys(actual[scope]), ...Object.keys(reference[scope])]);
    assert.deepEqual([...keys].filter(key => actual[scope][key] !== reference[scope][key]), [], scope);
  }
  assert.deepEqual(resolveThemeCapabilityAttrs(fallbackTheme), resolveThemeCapabilityAttrs(blue));
  assert.deepEqual(fallbackTheme.motion, blue.motion);
  assert.ok(compileThemeCss(fallbackTheme) === compileThemeCss(blue), "基础渲染与默认蓝的完整样式不一致");
});

test("默认选择与目录顺序无关；同名用户主题不能代替默认蓝，但可主动选择", () => {
  const themes = [...bundled.themes].reverse();
  const styles = [...bundled.stylePacks].reverse();
  for (const id of [null, undefined, "", "default", "missing"]) {
    assert.equal(resolveThemePackage(id, themes, styles).id, "winui-blue");
  }
  assert.equal(resolveThemePackage("indigo", themes, styles).id, "indigo");
  const custom = themes.map(t => ({ ...t, origin: "user" as const }));
  const customStyles = styles.map(s => ({ ...s, origin: "user" as const }));
  assert.equal(resolveThemePackage(null, custom, customStyles), fallbackTheme);
  assert.equal(resolveThemePackage("winui-blue", custom, customStyles).origin, "user");
  assert.equal(resolveThemePackage(null, themes.filter(t => t.id !== "winui-blue"), styles), fallbackTheme);
});

test("移除：在临时副本分别缺少任一内置包或全部包，重建索引后旧选择必须回退", async t => {
  assert.deepEqual(bundled.errors, []);
  const ids = bundled.stylePacks.map(p => p.id);
  for (const missing of [...ids, null]) {
    await t.test(missing ?? "零包", ctx => {
      const root = scratch(ctx);
      const remaining = ids.filter(id => missing !== null && id !== missing);
      for (const id of remaining) {
        fs.cpSync(path.resolve("themes", id), path.join(root, "themes", id), { recursive: true });
      }
      const catalog = rebuild(root);
      assert.deepEqual(catalog.stylePacks.map(p => p.id), remaining);
      const expected = bundled.themes.filter(theme => remaining.includes(theme.targetStyle));
      assert.deepEqual(catalog.themes.map(p => p.id).sort(), expected.map(p => p.id).sort());
      const oldIds = bundled.themes.filter(theme => !remaining.includes(theme.targetStyle)).map(p => p.id);
      if (missing !== null) assert.ok(oldIds.length, "要验证的包必须有可被移除的配色");
      const blue = bundled.themes.find(t => t.id === "winui-blue");
      assert.ok(blue);
      for (const id of [null, ...oldIds, "stale-selection"]) {
        const active = resolveThemePackage(id, catalog.themes, catalog.stylePacks);
        assert.equal(active.id, remaining.includes(blue.targetStyle) ? blue.id : fallbackTheme.id);
        assert.ok(compileThemeCss(active) === compileThemeCss(blue), `缺少 ${missing ?? "全部包"} 时未恢复默认蓝`);
        assert.deepEqual(resolveThemeCapabilityAttrs(active), resolveThemeCapabilityAttrs(blue));
      }
    });
  }
});

test("新增：只放入一个陌生主题目录，经真实构建和索引读取后，声明值到达三个控件", t => {
  const root = scratch(t);
  assert.equal(rebuild(root).stylePacks.length, 0);
  fs.cpSync(sample, path.join(root, "themes", "paper-ink"), { recursive: true });
  const catalog = rebuild(root);
  assert.deepEqual(catalog.stylePacks.map(p => p.id), [manifest.id]);
  const active = resolveThemePackage(String(scheme.id), catalog.themes, catalog.stylePacks);
  assert.equal(active.id, scheme.id, "不接受静默回退到宿主默认主题");
  assertSampleTokens(active);
});

test("用户目录：安装、错误更新、同 ID 重载和物理移除，均不得丢失其他包", t => {
  const root = scratch(t);
  const loader = new ThemePackLoader({
    dataDir: path.join(root, "user"), bundledThemesDir: path.resolve("dist/themes"), strictBundled: true,
  });
  const installer = new ThemeInstaller(loader);
  const before = loader.loadAll();
  assert.deepEqual(before.errors, []);
  const initialDirs = fs.readdirSync(loader.dataThemesDir);
  assert.deepEqual(initialDirs.sort(), before.stylePacks.map(p => p.id).sort());
  assert.equal(installer.importDirectory(sample), manifest.id);
  const current = () => {
    const catalog = loader.loadAll();
    assert.deepEqual(catalog.errors, []);
    const active = resolveThemePackage(String(scheme.id), catalog.themes, catalog.stylePacks);
    assert.equal(active.id, scheme.id);
    return active;
  };
  assertSampleTokens(current());
  const invalid = { ...samplePack, capabilities: { pointLight: "true" } };
  assert.throws(() => installer.importBuffer("bad.json", Buffer.from(JSON.stringify(invalid))), /pointLight/);
  assertSampleTokens(current());
  assert.deepEqual(fs.readdirSync(loader.dataThemesDir).sort(), [...initialDirs, manifest.id].sort());
  const source = path.join(root, "input");
  fs.cpSync(sample, source, { recursive: true });
  const replacement = read(`${source}/style.json`);
  const ui = replacement.ui as Record<string, Record<string, string>>;
  ui.shared["--ui-btn-radius"] = "19px";
  fs.writeFileSync(path.join(source, "style.json"), JSON.stringify(replacement));
  assert.equal(installer.importDirectory(source), manifest.id);
  assert.equal(compileThemeTokenPayload(current()).shared["--ui-btn-radius"], "19px");
  installer.removePack(String(manifest.id));
  assert.deepEqual(fs.readdirSync(loader.dataThemesDir).sort(), initialDirs);
  assert.deepEqual(loader.loadAll(), before);
});

test("衍生配色继承声明，局部覆盖只替换指定项", () => {
  const { stylePack } = compileDeclarativeThemePack(samplePack);
  assert.ok(stylePack);
  const context = { knownStylePacks: new Map([[stylePack.id, stylePack]]) };
  const color = {
    schemaVersion: 1, id: "other-blue", name: "另一种蓝", targetStyle: stylePack.id, seed: "#2862B6",
  };
  const derived = compileDeclarativeThemePack({ ...color, kind: "color-scheme" }, context).themes[0];
  assertSampleTokens(derived);
  const variant = compileDeclarativeThemePack({
    ...color, kind: "style-pack", ui: { shared: { "--ui-btn-radius": "12px" }, light: {}, dark: {} },
    capabilities: { cardHover: "overlay" },
  }, context).themes[0];
  const original = compileThemeTokenPayload(derived);
  const expected = { ...original, shared: { ...original.shared, "--ui-btn-radius": "12px" } };
  assert.deepEqual(compileThemeTokenPayload(variant), expected);
  assert.equal(resolveThemeCapabilityAttrs(derived)["data-card-hover"], "surface");
  assert.equal(resolveThemeCapabilityAttrs(variant)["data-card-hover"], "overlay");
  assertSampleTokens(derived);
});

test("包契约：只翻转 pointLight，能力输出必须变化，三控件令牌不得串改", () => {
  const off = compileDeclarativeThemePack(samplePack).themes[0];
  const on = compileDeclarativeThemePack({ ...samplePack, capabilities: { pointLight: true } }).themes[0];
  assertSampleTokens(off);
  assertSampleTokens(on);
  const attrs = resolveThemeCapabilityAttrs(off);
  assert.equal(attrs["data-point-light"], "false");
  assert.deepEqual(resolveThemeCapabilityAttrs(on), { ...attrs, "data-point-light": "true" });
  assert.deepEqual(compileThemeTokenPayload(off), compileThemeTokenPayload(on));
});

test("导入白名单：同一份合法样包必须先能加载，再单独破坏字段；拒绝全部不算通过", t => {
  const root = scratch(t);
  const packDir = path.join(root, "paper-ink");
  fs.cpSync(sample, packDir, { recursive: true });
  const { errors, themes } = loadThemeDirectory(root);
  assert.deepEqual(errors, [], "正对照未通过，尚不能证明负向校验有效");
  assert.equal(themes[0]?.id, scheme.id);
  assertSampleTokens(themes[0]);
  const baseUi = style.ui as Record<string, Record<string, string>>;
  const mutations = [
    { ui: { ...baseUi, shared: { ...baseUi.shared, "--ui-not-registered": "7px" } } },
    { ui: { ...baseUi, shared: { ...baseUi.shared, "--sys-primary": "#000000" } } },
    { ui: { ...baseUi, light: { "--ui-card-bg": "var(--unknown)" } } },
    { ui: { ...baseUi, dark: { "--ui-card-bg": "url(example.png)" } } },
    { ui: { ...baseUi, dark: { "--ui-card-bg": "red; color:blue" } } },
    { ui: { ...baseUi, light: { "--ui-card-bg": "red} body {color:blue" } } },
    { ui: { ...baseUi, shared: { "--ui-card-bg": "#FFAABB" } } },
    { ui: { ...baseUi, dark: { "--ui-btn-radius": "14px" } } },
    { ui: { ...baseUi, shared: { "--ui-btn-radius": "var(--ui-card-radius-xl)" } } },
    { ui: { ...baseUi, shared: { "--ui-btn-radius": "#FFAABB" } } },
    { ui: { ...baseUi, shared: { "--ui-btn-radius": "var(--sys-primary)" } } },
    { ui: { ...baseUi, shared: { "--ui-btn-radius": "-12px" } } },
    { ui: { ...baseUi, dark: { "--ui-card-shadow": "0 0 -3px #112233" } } },
    { ui: { ...baseUi, shared: { "--ui-btn-toolbar-radius": "var(--ui-card-radius-xl)" } } },
    { ui: { ...baseUi, dark: { "--ui-btn-toolbar-radius": "13px" } } },
    { ui: { ...baseUi, extra: {} } },
    { ui: { ...baseUi, light: { "--ui-card-bg": "var(--sys-surface, red)" } } },
    { ui: { ...baseUi, light: [] } },
    { capabilities: { menuIndicator: "custom" } },
    { ui: { ...baseUi, shared: { "--ui-menu-check-display": "block" } } },
    { ui: { ...baseUi, shared: { "--ui-dialog-backdrop-filter": "blur(8px) url(x)" } } },
    { ui: { ...baseUi, shared: { "--ui-confirm-width": "0px" } } },
    { ui: { ...baseUi, shared: { "--ui-confirm-radius": "var(--ui-btn-radius)" } } },
    { ui: { ...baseUi, dark: { "--ui-confirm-bg": "transparent" } } },
    { ui: { ...baseUi, light: { "--ui-dialog-bg": "#ffffff00" } } },
    { capabilities: { cardHover: "unknown" } },
    { capabilities: [] },
    { ui: { shared: {}, light: {} } },
    { ui: { ...baseUi, light: { "--ui-card-border": "1px solid var(--sys-control-radius)" } } },
    { capabilities: { pointLight: "false" } },
    { capabilities: { pointLight: false, unknownFeature: true } },
    { selector: "body" },
  ];
  // 同一编译入口也必须接受正对照，不能仅凭模块化文件预检就给编译器记功。
  assertSampleTokens(compileDeclarativeThemePack(samplePack).themes[0]);
  for (const change of mutations) {
    const reason = `不应接受 ${JSON.stringify(change)}`;
    assert.throws(() => compileDeclarativeThemePack({ ...samplePack, ...change }),
      /ui\.|capabilities|selector|未授权/, reason);
    fs.writeFileSync(path.join(packDir, "style.json"), JSON.stringify({ ...style, ...change }));
    const rejected = loadThemeDirectory(root);
    assert.deepEqual(rejected.errors.map(e => e.id), [manifest.id], reason);
    assert.equal(rejected.stylePacks.length + rejected.themes.length, 0, reason);
  }
});

test("存量保护：编译后的令牌允许干净的已登记值，拒绝野生键、未声明引用和注入值", () => {
  assert.throws(() => validateCssVarReferences("host.css", ".ui-card { --sys-primary: red; }"),
    /FORBIDDEN_CSS_CONTRACT_REDECLARATION/);
  const snapshot = structuredClone(compileDeclarativeThemePack(samplePack).themes[0]);
  assert.ok(snapshot.ui);
  snapshot.ui.shared["--ui-btn-radius"] = "var(--sys-primary)";
  assert.throws(() => compileThemeCss(snapshot), /ui.shared/);
  const valid = compileThemeTokenPayload(fallbackTheme);
  valid.shared["--ui-btn-radius"] = "7px";
  validateTier2TokenPayload(valid);
  for (const patch of [
    { "--ui-unknown": "7px" }, { "--ui-btn-radius": "var(--not-declared)" },
    { "--ui-btn-radius": "url(example.png)" }, { "--ui-btn-radius": "7px; color: red" },
  ] as Record<string, string>[]) {
    const bad = { ...valid, shared: { ...valid.shared, ...patch } };
    assert.throws(() => validateTier2TokenPayload(bad), /UNDECLARED_TIER2_TOKEN|UNSAFE_TIER2_TOKEN_VALUE/);
  }
});

test("换调色算法不换控件、动效和布局；显式光学值不能被默认强度覆盖", () => {
  const make = (colorSystem: string) => compileDeclarativeThemePack({
    schemaVersion: 3, kind: "style-pack", id: "test-palette", name: "Demo", colorSystem,
    schemes: [scheme], ui: { shared: { "--ui-specular-rim": "none", "--ui-ambient-glow": "none" }, light: {}, dark: {} },
  }).themes[0];
  const baseline = make("custom");
  assert.notDeepEqual(baseline.palette, make("tonal").palette);
  for (const name of ["fluent", "flat", "tonal"]) {
    const current = make(name);
    assert.deepEqual(current.motion, baseline.motion);
    assert.deepEqual(current.layout, baseline.layout);
    assert.deepEqual(current.typography, baseline.typography);
    assert.deepEqual(resolveThemeCapabilityAttrs(current), resolveThemeCapabilityAttrs(baseline));
    const tokens = compileThemeTokenPayload(current);
    assert.deepEqual(tokens.shared, compileThemeTokenPayload(baseline).shared);
    assert.equal(tokens.shared["--ui-ambient-glow"], "none");
    assert.equal(tokens.shared["--ui-specular-rim"], "none");
  }
  assert.throws(() => make("constructor"), /colorSystem/);
});

test("旧包字段只在导入时生效，兼容 beta2 的 v3 包且不覆盖显式能力", () => {
  const input = {
    schemaVersion: 3, kind: "style-pack", id: "legacy-demo", name: "Demo", colorSystem: "custom",
    craft: { controlChrome: "md3", surfaceMaterial: "tonal", focusRingStyle: "md3-outline" },
    schemes: [scheme],
  };
  const legacy = compileDeclarativeThemePack(input);
  const modern = compileDeclarativeThemePack({ ...input, craft: {}, colorSystem: "tonal" });
  assert.deepEqual(legacy.themes[0].palette, modern.themes[0].palette);
  assert.equal(legacy.themes[0].capabilities?.iconSet, "md3");
  assert.equal(resolveThemeCapabilityAttrs(legacy.themes[0])["data-loading-indicator"], "morph");
  assert.equal(resolveThemeCapabilityAttrs(modern.themes[0])["data-loading-indicator"], "ring");
  assert.equal(compileThemeTokenPayload(legacy.themes[0]).shared["--ui-icon-btn-size"], "40px");
  for (const craft of [legacy.stylePack!.craft, legacy.themes[0].craft]) {
    for (const key of Object.keys(input.craft)) assert.ok(!Object.hasOwn(craft, key));
  }
  const explicit = compileDeclarativeThemePack({ ...input, colorSystem: "flat", capabilities: { iconSet: "fluent", loadingIndicator: "ring" },
    ui: { shared: { "--ui-icon-btn-size": "33px" }, light: {}, dark: {} },
  });
  assert.equal(explicit.stylePack!.paletteMode, "flat");
  assert.equal(resolveThemeCapabilityAttrs(explicit.themes[0])["data-loading-indicator"], "ring");
  assert.equal(explicit.themes[0].capabilities?.iconSet, "fluent");
  assert.equal(compileThemeTokenPayload(explicit.themes[0]).shared["--ui-icon-btn-size"], "33px");
  for (const key of Object.keys(input.craft)) {
    assert.throws(() => compileDeclarativeThemePack({ ...input, craft: { [key]: "constructor" } }), /仅允许/);
  }
});
