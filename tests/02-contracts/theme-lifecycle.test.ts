import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { THEME_SCHEMA_VERSION } from "../../shared/theme-fields";
import { ThemeInstaller } from "../../core/theme-installer";
import { buildThemePacksSync, ThemePackLoader, type ThemePackLoadResult } from "../../core/theme-loader";
import { startArchiveServerAsync } from "../../server/index";
import { compileThemeCss, fallbackTheme, resolveThemePackage } from "../../shared/theme";

function fixture(t: TestContext) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "roamer-theme-life-"));
  t.after(() => {
    assert.equal(fs.realpathSync(root), root);
    assert.equal(path.dirname(root), parent);
    fs.rmSync(root, { recursive: true, force: true });
    assert.ok(!fs.existsSync(root));
  });
  function build(name: string, bundledThemes?: string[]) {
    const result = buildThemePacksSync({ targetDistDir: path.join(root, name), bundledThemes });
    return path.dirname(result.outFile);
  }
  const options = (dir: string, user = "data") => ({
    dataDir: path.join(root, user), bundledThemesDir: dir, strictBundled: true,
  });
  const open = (dir: string, user?: string) => new ThemePackLoader(options(dir, user));
  return { root, build, open, options };
}

function ids(loader: ThemePackLoader) {
  const result = loader.loadAll();
  assert.deepEqual(result.errors, []);
  return result.stylePacks.map(p => p.id).sort();
}

test("Profile 是首次安装清单，删除、重启或升级都不补装；不同用户互不影响", t => {
  const { build, open } = fixture(t);
  const subset = build("one", ["material-you"]);
  const full = build("pair", ["winui3", "material-you"]);
  const first = open(subset);
  assert.deepEqual(ids(first), ["material-you"]);
  assert.deepEqual(fs.readdirSync(first.dataThemesDir), ["material-you"]);
  new ThemeInstaller(first).removePack("material-you");
  assert.deepEqual(ids(open(subset)), []);
  assert.deepEqual(ids(open(full)), []);
  const second = open(full, "second");
  assert.deepEqual(ids(second), ["material-you", "winui3"]);
  const folder = fs.realpathSync(second.dataThemesDir);
  assert.equal(folder, second.dataThemesDir);
  fs.rmSync(folder, { recursive: true });
  assert.deepEqual(ids(open(full, "second")), []);
  const bare = build("one", []);
  assert.deepEqual(fs.readdirSync(bare), ["index.json"]);
  assert.deepEqual(ids(open(bare, "third")), []);
  assert.deepEqual(ids(open(full, "third")), []);
});

test("发行介质缺失或损坏不阻塞管理；已有同 ID 用户包不被首次迁移覆盖", t => {
  const { build, open } = fixture(t);
  const dir = build("pair", ["winui3", "material-you"]);
  const file = path.join(dir, "winui3.zip");
  const zip = fs.readFileSync(file);
  fs.unlinkSync(file);
  const absent = open(dir);
  assert.deepEqual(ids(absent), ["material-you"]);
  assert.equal(absent.defaultArchive(), null);
  assert.equal(new ThemeInstaller(absent).importBuffer("winui3.zip", zip), "winui3");
  assert.equal(absent.defaultArchive(), null, "不能把用户导入的同名包作为下载源");
  fs.writeFileSync(file, "invalid");
  const damaged = open(dir, "other");
  const partial = damaged.loadAll();
  assert.deepEqual(partial.errors.map(e => e.id), ["winui3"]);
  assert.equal(damaged.defaultArchive(), null);
  assert.deepEqual(partial.stylePacks.map(p => p.id), ["material-you"]);
  new ThemeInstaller(damaged).removePack("material-you");
  assert.deepEqual(ids(damaged), []);
  fs.writeFileSync(file, zip);
  const migrated = open(dir, "existing");
  const userDir = path.join(migrated.dataThemesDir, "winui3");
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(path.join(userDir, "theme.json"), JSON.stringify({
    schemaVersion: 1, kind: "style-pack", id: "winui3", name: "用户自制", seed: "#2456B3",
  }));
  const result = migrated.loadAll();
  const custom = result.stylePacks.find(p => p.id === "winui3");
  assert.equal(custom?.name, "用户自制");
  assert.equal(custom.origin, "user");
  assert.equal(resolveThemePackage(null, result.themes, result.stylePacks), fallbackTheme);
});

test("预装包能卸载并从原 ZIP 装回，错误替换不破坏旧包，安装不等于启用", t => {
  const { build, open } = fixture(t);
  const dir = build("pair", ["winui3", "material-you"]);
  const loader = open(dir);
  const installer = new ThemeInstaller(loader);
  installer.removePack("winui3"); // 未请求过目录也必须先完成首次安装
  assert.deepEqual(ids(loader), ["material-you"]);
  const archive = fs.readFileSync(path.join(dir, "winui3.zip"));
  assert.equal(installer.importBuffer("winui3.zip", archive), "winui3");
  assert.throws(() => installer.importBuffer("bad.zip", Buffer.from("broken")));
  assert.throws(() => installer.importBuffer("bad.json", Buffer.from(JSON.stringify({
    schemaVersion: 1, kind: "color-scheme", id: "winui3", name: "冲突", seed: "#0078D4",
  }))));
  const { themes, stylePacks } = open(dir).loadAll();
  assert.equal(themes.filter(s => s.targetStyle === "winui3").length, 5);
  assert.equal(resolveThemePackage(null, themes, stylePacks), fallbackTheme);
  assert.equal(resolveThemePackage("winui-green", themes, stylePacks).origin, "user");
  const unrelated = path.join(loader.dataThemesDir, "not-a-pack");
  fs.mkdirSync(unrelated);
  assert.throws(() => installer.removePack("not-a-pack"));
  assert.ok(fs.existsSync(unrelated));
});

test("真实 HTTP：从发行包下载的 ZIP 可在零包版导入、选色和卸载，且不需重启", async t => {
  const { root, build, options } = fixture(t);
  const plugins = path.join(root, "empty-plugins");
  fs.mkdirSync(plugins);
  const start = async (dir: string, user: string) => startArchiveServerAsync({
    ...options(dir, user), port: 0, writeRuntimeFile: false, userHome: path.join(root, "home"),
    strictBundledThemes: true, builtinPluginsDir: plugins, clientDistDir: path.join(root, "client"),
    stdioEntryPath: path.join(root, "mcp.mjs"),
  });
  const full = await start(build("pair", ["winui3", "material-you"]), "publisher");
  const bare = await start(build("bare", []), "reader");
  try {
    const url = `${bare.url}/api/themes`;
    const headers = { Origin: bare.url, "Content-Type": "application/json" };
    assert.deepEqual((await (await fetch(url)).json() as ThemePackLoadResult).stylePacks, []);
    assert.equal((await fetch(`${url}/default.zip`)).status, 404);
    const published = `${full.url}/api/themes`;
    const removed = await fetch(`${published}/winui3`, { method: "DELETE", headers: { Origin: full.url } });
    assert.equal(removed.status, 200);
    const response = await fetch(`${published}/default.zip`);
    assert.equal(response.headers.get("content-type"), "application/zip");
    assert.match(response.headers.get("content-disposition") ?? "", /winui3\.zip/);
    const contentBase64 = Buffer.from(await response.arrayBuffer()).toString("base64");
    const imported = await fetch(`${url}/import`, {
      method: "POST", headers, body: JSON.stringify({ filename: "winui3.zip", contentBase64 }),
    });
    assert.equal(imported.status, 200);
    const catalog = await imported.json() as ThemePackLoadResult & { importedPackId: string };
    assert.equal(catalog.importedPackId, "winui3");
    assert.equal(catalog.themes.length, 5);
    const selected = resolveThemePackage("winui-green", catalog.themes, catalog.stylePacks);
    assert.equal(selected.id, "winui-green");
    assert.ok(compileThemeCss(selected) !== compileThemeCss(fallbackTheme));
    const empty = await (await fetch(`${url}/winui3`, { method: "DELETE", headers })).json() as ThemePackLoadResult;
    assert.deepEqual(empty.stylePacks, []);
    assert.deepEqual(empty.themes, []);
    assert.equal(resolveThemePackage(selected.id, empty.themes, empty.stylePacks), fallbackTheme);
  } finally {
    await Promise.all([full.shutdown(), bare.shutdown()]);
  }
});

test("未来契约先于未知字段报错；不覆盖已选中的旧包，旧版单文件仍能导入", t => {
  const { root, open, build } = fixture(t);
  const loader = open(build("empty", []));
  const installer = new ThemeInstaller(loader);
  const old = { schemaVersion: 1, kind: "style-pack", id: "ink", name: "纸墨", seed: "#2456B3" };
  installer.importBuffer("ink.json", Buffer.from(JSON.stringify(old)));
  const original = loader.loadAll().themes[0];
  const dir = path.join(root, "future");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ ...old, schemaVersion: THEME_SCHEMA_VERSION + 1, unknown: true }));
  fs.writeFileSync(path.join(dir, "style.json"), JSON.stringify({ unknown: {} }));
  assert.throws(() => installer.importDirectory(dir), /更新.*会话漫游机/);
  assert.throws(() => installer.importBuffer("ink.json", Buffer.from(JSON.stringify({ ...old, schemaVersion: THEME_SCHEMA_VERSION + 1, unknown: true }))), /更新.*会话漫游机/);
  assert.deepEqual(loader.loadAll().themes[0], original);
  const next = { ...old, schemaVersion: 2, capabilities: { menuIndicator: "check" } };
  assert.throws(() => installer.importBuffer("ink.json", Buffer.from(JSON.stringify({ ...next, schemaVersion: 1 }))), /格式版本过低/);
  installer.importBuffer("ink.json", Buffer.from(JSON.stringify(next)));
  assert.equal(loader.loadAll().themes[0].capabilities?.menuIndicator, "check");
});

// 发行包是测试输入，不是宿主依赖。先以双包清单启动和升级，随后只用 ZIP 引入新表面。
test("独立光效包：旧安装不被补装，五种配色可热加载，物理移除后原有包逐项不变", t => {
  const { build, open } = fixture(t);
  const original = open(build("pair", ["winui3", "material-you"])).loadAll();
  const full = build("all");
  const loader = open(full);
  assert.deepEqual(loader.loadAll(), original);
  assert.deepEqual(ids(open(full, "new-user")), ["harmony7", "material-you", "winui3"]);
  const installer = new ThemeInstaller(loader);
  const zip = fs.readFileSync(path.join(full, "harmony7.zip"));
  assert.equal(installer.importBuffer("external.zip", zip), "harmony7");
  const catalog = loader.loadAll();
  assert.deepEqual(catalog.errors, []);
  const schemes = catalog.themes.filter(x => x.targetStyle === "harmony7");
  assert.deepEqual(schemes.map(x => x.name), ["宇宙蓝", "苍穹青", "翡翠绿", "雅丹橙", "星河紫"]);
  assert.equal(new Set(schemes.map(x => x.palette.dark.primary)).size, 5);
  for (const scheme of schemes) {
    assert.equal(scheme.origin, "user");
    assert.equal(scheme.palette.light.background, "#F1F3F5");
    assert.equal(scheme.palette.dark.background, "#000000");
    assert.equal(scheme.elevation.darkAtmospherePercent, 0);
    assert.equal(scheme.ui?.light["--ui-card-border"], "0");
    assert.equal(scheme.ui?.dark["--ui-card-shadow"], "none");
    assert.equal(scheme.capabilities?.pointLight, true);
    assert.deepEqual(scheme.capabilities.pointLightTargets, ["rail", "dock", "action"]);
    assert.doesNotThrow(() => compileThemeCss(scheme));
  }
  const installed = path.join(loader.dataThemesDir, "harmony7");
  assert.equal(fs.realpathSync(installed), installed);
  fs.rmSync(installed, { recursive: true });
  const remaining = open(full).loadAll();
  assert.deepEqual(remaining, original);
  const fallback = resolveThemePackage(schemes[0].id, remaining.themes, remaining.stylePacks);
  assert.equal(compileThemeCss(fallback), compileThemeCss(fallbackTheme));
  assert.equal(installer.importBuffer("external.zip", zip), "harmony7");
  installer.removePack("harmony7");
  assert.deepEqual(open(full).loadAll(), original);
});
