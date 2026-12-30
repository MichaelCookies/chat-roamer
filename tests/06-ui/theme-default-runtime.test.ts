import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";
import { flushPromises, mount } from "@vue/test-utils";
import UiIcon from "../../src/components/ui/UiIcon.vue";
import { FLUENT_ICON_PATHS, MD3_ICON_PATHS } from "../../src/icons";
import AppearanceDialog from "../../src/components/AppearanceDialog.vue";
import { assembleThemeCatalog, compileThemeCss, fallbackTheme, resolveThemeCapabilityAttrs } from "../../shared/theme";
import { createThemeRuntime } from "../../src/theme/plugin";

after(closeSharedDomWindow);

const catalog = assembleThemeCatalog(JSON.parse(fs.readFileSync("dist/themes/index.json", "utf8")));
const blue = catalog.themes.find(t => t.id === "winui-blue")!;
const other = catalog.themes.find(t => t.id === "indigo")!;
const reversed = { themes: [...catalog.themes].reverse(), stylePacks: [...catalog.stylePacks].reverse(), errors: [] };
const onlyOther = {
  themes: catalog.themes.filter(t => t.targetStyle === other.targetStyle),
  stylePacks: catalog.stylePacks.filter(p => p.id === other.targetStyle), errors: [],
};
const empty = { themes: [], stylePacks: [], errors: [] };
const key = "chat-roamer.theme";
const snapshot = "chat-roamer.theme-snapshot";
type Runtime = ReturnType<typeof createThemeRuntime>;

function assertApplied(runtime: Runtime, expected: typeof blue) {
  const root = document.documentElement;
  assert.equal(runtime.activeThemeId.value, expected.id);
  assert.equal(runtime.activeTheme.value.id, expected.id);
  assert.equal(runtime.surfaceStyle.value, expected.targetStyle);
  assert.equal(root.dataset.themeId, expected.id);
  assert.equal(root.dataset.surfaceStyle, expected.targetStyle);
  for (const [attr, value] of Object.entries(resolveThemeCapabilityAttrs(expected))) {
    assert.equal(root.getAttribute(attr), value, attr);
  }
  const sheets = Array.from(document.head.querySelectorAll("style")).filter(s => s.textContent?.includes("--ui-btn-radius:"));
  assert.equal(sheets.length, 1);
  assert.ok(sheets[0].textContent === compileThemeCss(expected), "DOM 中生效的完整样式必须匹配当前主题");
}

test("未选、首屏、刷新与恢复默认使用产品蓝；仅剩其他主题时不擅自替用户选择", async t => {
  const env = setupDomTestEnv();
  env.setFetchHandler(() => reversed);
  const runtime = createThemeRuntime();
  t.after(() => { runtime.dispose(); env.cleanup(); });
  assertApplied(runtime, fallbackTheme);
  await flushPromises();
  assertApplied(runtime, blue);
  assert.equal(localStorage.getItem(key), null);
  runtime.registerExternalThemes(onlyOther.themes, [], onlyOther.stylePacks);
  assertApplied(runtime, fallbackTheme);
  assert.deepEqual(runtime.stylePacks.value.map(p => p.id), [other.targetStyle]);
  assert.equal(runtime.availableThemes.value.length, 0);
  runtime.setTheme(other.id);
  assertApplied(runtime, other);
  runtime.resetAppearance();
  assertApplied(runtime, fallbackTheme);
  assert.equal(localStorage.getItem(key), null);
  assert.equal(localStorage.getItem(snapshot), null);
  runtime.registerExternalThemes(reversed.themes, [], reversed.stylePacks);
  assertApplied(runtime, blue);
  runtime.setTheme("winui-green");
  runtime.resetAppearance();
  assertApplied(runtime, blue);
  assert.equal(localStorage.getItem(key), null);
});

test("选择排第一的其他包也要记住；重启、重排不丢选择，包移除才清掉偏好和旧快照", async t => {
  const env = setupDomTestEnv();
  env.setFetchHandler(() => reversed);
  let runtime = createThemeRuntime();
  t.after(() => { runtime.dispose(); env.cleanup(); });
  await flushPromises();
  runtime.setTheme(other.id);
  assert.equal(localStorage.getItem(key), other.id);
  runtime.setPreference("dark");
  runtime.dispose();
  env.setFetchHandler(() => ({ ...catalog, errors: [] }));
  runtime = createThemeRuntime();
  await flushPromises();
  assertApplied(runtime, other);
  env.setFetchHandler(() => { throw new Error("目录请求暂不可用"); });
  await runtime.reloadExternalThemes();
  assertApplied(runtime, other);
  assert.equal(localStorage.getItem(key), other.id);
  env.setFetchHandler(() => empty);
  await runtime.reloadExternalThemes();
  assertApplied(runtime, fallbackTheme);
  assert.equal(document.documentElement.dataset.themeVariant, "dark");
  assert.equal(localStorage.getItem(key), null);
  assert.equal(localStorage.getItem(snapshot), null);
  assert.equal(runtime.stylePacks.value.length + runtime.themes.value.length, 0);
  runtime.registerExternalThemes(reversed.themes, [], reversed.stylePacks);
  assertApplied(runtime, blue);
});

test("冷启动时已删除的包不能靠旧快照重新出现，确认空目录后仍能导入并主动选用", async t => {
  const env = setupDomTestEnv();
  localStorage.setItem(key, other.id);
  localStorage.setItem(snapshot, JSON.stringify(other));
  env.setFetchHandler(url => url === "/api/themes/import-dir"
    ? { ...onlyOther, importedPackId: other.targetStyle } : empty);
  const runtime = createThemeRuntime();
  t.after(() => { runtime.dispose(); env.cleanup(); });
  assertApplied(runtime, fallbackTheme);
  await flushPromises();
  assertApplied(runtime, fallbackTheme);
  assert.equal(localStorage.getItem(key), null);
  assert.equal(localStorage.getItem(snapshot), null);
  await runtime.importThemeFromDirectory("mock-theme-dir");
  assertApplied(runtime, fallbackTheme);
  assert.equal(runtime.stylePacks.value.length, 1);
  runtime.setSurfaceStyle(other.targetStyle);
  assertApplied(runtime, other);
});

test("旧偏好仍可选择已安装的配色；同 ID 损坏更新不能把旧 CSS 和新身份拼在一起", async t => {
  const env = setupDomTestEnv();
  localStorage.setItem("aistudio-archive.theme", "fluent-emerald");
  env.setFetchHandler(() => reversed);
  const runtime = createThemeRuntime();
  t.after(() => { runtime.dispose(); env.cleanup(); });
  await flushPromises();
  const green = catalog.themes.find(t => t.id === "winui-green")!;
  assertApplied(runtime, green);
  const broken = structuredClone(green);
  broken.ui!.shared["--ui-btn-radius"] = "-1px";
  runtime.registerExternalThemes([broken, other], [], catalog.stylePacks);
  assertApplied(runtime, fallbackTheme);
  assert.equal(localStorage.getItem(key), null);
  assert.equal(localStorage.getItem("aistudio-archive.theme"), null);
  assert.ok(runtime.externalThemeErrors.value.some(e => e.id === broken.id));
  runtime.setTheme(other.id);
  assertApplied(runtime, other);
});

test("空目录下能从真实设置入口重新导入、选择和恢复默认，不伪造已安装包", async t => {
  const env = setupDomTestEnv();
  env.setFetchHandler(url => url === "/api/themes/import"
    ? { ...onlyOther, importedPackId: other.targetStyle } : empty);
  const runtime = createThemeRuntime();
  const wrapper = mount(AppearanceDialog, {
    props: { open: true }, attachTo: document.body, global: { plugins: [runtime] },
  });
  t.after(() => { wrapper.unmount(); runtime.dispose(); env.cleanup(); });
  await flushPromises();
  const button = (label: string) => {
    const found = wrapper.findAll("button").find(b => b.text().includes(label));
    assert.ok(found, `未找到${label}`);
    return found;
  };
  assertApplied(runtime, fallbackTheme);
  assert.equal(wrapper.findAll(".theme-title-group").length, 0);
  await button("导入主题包").trigger("click");
  await button("选择主题文件").trigger("click");
  // 仅替代系统文件选择器与 HTTP；目录安装器另由 ThemeInstaller 契约覆盖。
  const input = wrapper.get('input[type="file"]');
  const file = new File([JSON.stringify({ schemaVersion: 1, kind: "style-pack", id: other.targetStyle,
    name: onlyOther.stylePacks[0].name, seed: other.seed })], "pack.json");
  Object.defineProperty(input.element, "files", { value: [file], configurable: true });
  await input.trigger("change");
  await flushPromises();
  assert.equal(env.fetchCalls.filter(c => c.url === "/api/themes/import" && c.method === "POST").length, 1);
  assertApplied(runtime, fallbackTheme);
  const cards = wrapper.findAll(".appearance-option").filter(card => card.find(".theme-title-group").exists());
  assert.equal(cards.length, 1);
  await cards[0].trigger("click");
  assertApplied(runtime, other);
  assert.doesNotMatch(wrapper.text(), /选择该主题即可使用|已安装「/);
  const message = "此主题包需要更新版本的会话漫游机，请更新应用后重试。";
  env.setFetchHandler(() => ({ __status: 400, payload: { error: message } }));
  await input.trigger("change");
  await flushPromises();
  assert.ok(wrapper.text().includes(message));
  assert.equal(localStorage.getItem(key), other.id);
  assertApplied(runtime, other);
  await button("恢复默认外观").trigger("click");
  assertApplied(runtime, fallbackTheme);
  assert.equal(wrapper.findAll(".theme-title-group").length, 1);
});

test("较早的目录请求即使最后返回，也不能恢复已删除的主题", async t => {
  const env = setupDomTestEnv();
  env.setFetchHandler(() => reversed);
  const runtime = createThemeRuntime();
  t.after(() => { runtime.dispose(); env.cleanup(); });
  await flushPromises();
  runtime.setTheme(other.id);
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  env.setFetchHandler(async (_url, method) => {
    if (method === "DELETE") return { ...empty, removedPackId: other.targetStyle };
    await slow;
    return reversed;
  });
  const old = runtime.reloadExternalThemes();
  await runtime.removeThemePack(other.targetStyle);
  release();
  await old;
  assertApplied(runtime, fallbackTheme);
  assert.equal(runtime.themes.value.length, 0);
  assert.equal(localStorage.getItem(key), null);
});

test("预装与手动主题都能取消或确认卸载；缺少默认包时仍能从其他包旁下载", async t => {
  const env = setupDomTestEnv();
  const current = { ...onlyOther, hasDefaultThemeArchive: true };
  env.setFetchHandler((url, method) => {
    if (method === "DELETE" && url === `/api/themes/${blue.targetStyle}`) return current;
    if (method === "DELETE" && url === `/api/themes/${other.targetStyle}`) return empty;
    if (method === "GET" && url === "/api/themes") return reversed;
    throw new Error(`unexpected ${method} ${url}`);
  });
  const runtime = createThemeRuntime();
  const wrapper = mount(AppearanceDialog, {
    props: { open: true }, attachTo: document.body, global: { plugins: [runtime] },
  });
  t.after(() => { wrapper.unmount(); runtime.dispose(); env.cleanup(); });
  await flushPromises();
  const row = (name: string) => {
    const pack = wrapper.findAll(".theme-pack-row").find(card => card.text().includes(name));
    assert.ok(pack);
    return pack;
  };
  const button = (label: string) => {
    const result = wrapper.findAll("button").find(b => b.text() === label);
    assert.ok(result, label);
    return result;
  };
  const deletes = () => env.fetchCalls.filter(c => c.method === "DELETE");
  assert.equal(wrapper.findAll(".theme-pack-row .theme-remove-trigger").length, reversed.stylePacks.length);
  assert.equal(wrapper.find(".theme-recommendation").exists(), false);
  runtime.setTheme(other.id);
  await row("WinUI3").get(".theme-remove-trigger").trigger("click");
  assertApplied(runtime, other);
  assert.equal(deletes().length, 0);
  await button("取消").trigger("click");
  assert.equal(deletes().length, 0);
  await row("WinUI3").get(".theme-remove-trigger").trigger("click");
  await button("确认卸载").trigger("click");
  await flushPromises();
  assert.equal(deletes().length, 1);
  assert.doesNotMatch(wrapper.text(), /已卸载「/);
  assertApplied(runtime, other);
  const link = wrapper.get(".theme-recommendation a");
  assert.equal(link.attributes("href"), "/api/themes/default.zip");
  assert.equal(link.attributes("download"), "winui3.zip");
  assert.equal(link.attributes("target"), undefined);
  assert.equal(wrapper.findAll(".theme-pack-row").length, 1);
  assert.ok(!wrapper.get(".theme-recommendation").text().includes("当前使用基础蓝"));
  await wrapper.get(".theme-pack-row .theme-remove-trigger").trigger("click");
  await button("确认卸载").trigger("click");
  await flushPromises();
  assert.equal(deletes().length, 2);
  assertApplied(runtime, fallbackTheme);
  assert.equal(wrapper.findAll(".theme-pack-row").length, 0);
  assert.match(wrapper.get(".theme-recommendation a").attributes("href") ?? "", /\/releases\/download\/v[^/]+\/winui3\.zip$/);
  assert.equal(wrapper.get(".theme-recommendation a").attributes("target"), "_blank");
  assert.ok(wrapper.get(".theme-recommendation").text().includes("当前使用基础蓝"));
});

test("同一图标按声明切换路径，缺失时只回退这一枚，卸载后恢复产品默认", async t => {
  const env = setupDomTestEnv();
  env.setFetchHandler(() => reversed);
  const runtime = createThemeRuntime();
  const icon = mount(UiIcon, { props: { name: "update" }, global: { plugins: [runtime] } });
  t.after(() => { icon.unmount(); runtime.dispose(); env.cleanup(); });
  const check = async (active: string, actual: string, path: string) => {
    await flushPromises();
    const root = document.documentElement;
    for (const attr of ["data-control-chrome", "data-surface-material", "data-focus-ring"]) {
      assert.equal(root.hasAttribute(attr), false);
    }
    assert.equal(root.dataset.iconSet, active);
    assert.equal(icon.attributes("data-icon-set"), actual);
    assert.equal(icon.get("path").attributes("d"), path);
  };
  await check("fluent", "fluent", FLUENT_ICON_PATHS.update!);
  runtime.setTheme(other.id);
  await check("md3", "md3", MD3_ICON_PATHS.update);
  runtime.registerExternalThemes([], [], []);
  await check("fluent", "fluent", FLUENT_ICON_PATHS.update!);
  await icon.setProps({ name: "archive" });
  await check("fluent", "md3", MD3_ICON_PATHS.archive);
  await icon.setProps({ name: "update" });
  await check("fluent", "fluent", FLUENT_ICON_PATHS.update!);
});
