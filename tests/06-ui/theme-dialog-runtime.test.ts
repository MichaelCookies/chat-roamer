import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after, type TestContext } from "node:test";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { assembleThemeCatalog, fallbackTheme } from "../../shared/theme";
import { compileDeclarativeThemePack } from "../../shared/theme-schema";
import { createThemeRuntime } from "../../src/theme/plugin";
import ClosePromptDialog from "../../src/components/ClosePromptDialog.vue";
import ClientRestartDialog from "../../src/components/ClientRestartDialog.vue";
import StopTaskConfirmDialog from "../../src/components/StopTaskConfirmDialog.vue";
import RestartConfirmDialog from "../../src/components/RestartConfirmDialog.vue";
import UiMenuItem from "../../src/components/ui/UiMenuItem.vue";
import UiSelect from "../../src/components/ui/UiSelect.vue";

after(closeSharedDomWindow);
const catalog = assembleThemeCatalog(JSON.parse(fs.readFileSync("dist/themes/index.json", "utf8")));
const empty = { themes: [], stylePacks: [], errors: [] };
async function setup(t: TestContext) {
  const env = setupDomTestEnv();
  env.setFetchHandler(() => empty);
  const runtime = createThemeRuntime();
  const global = { plugins: [runtime] };
  await flushPromises();
  t.after(() => { runtime.dispose(); env.cleanup(); });
  function select(id: string) {
    runtime.registerExternalThemes(catalog.themes, [], catalog.stylePacks);
    runtime.setTheme(id);
    return nextTick();
  }
  return { global, runtime, select };
}

test("关闭窗口：只有真实选项可切换为单选；切布局不能把隐藏的退出选择带进回车", async t => {
  const { global, select, runtime } = await setup(t);
  const w = mount(ClosePromptDialog, { global, attachTo: document.body, props: { open: false, runningTaskCount: 2 } });
  t.after(() => w.unmount());
  await w.setProps({ open: true });
  const dialog = w.get("dialog");
  const actions = () => w.findAll("footer button").map(b => b.text());
  assert.equal(runtime.activeTheme.value.id, fallbackTheme.id);
  assert.deepEqual(actions(), ["最小化到托盘", "中断并退出", "取消"]);
  await select("indigo");
  assert.deepEqual(actions(), ["取消", "确定"]);
  assert.equal(w.findAll('input[type="radio"]').length, 2);
  await w.get('input[type="checkbox"]').setValue(true);
  await w.findAll('input[type="radio"]')[1].setValue();
  assert.ok(w.findAll("footer button")[1].classes().includes("ui-btn--tone-error"));
  await w.get('input[type="checkbox"]').trigger("keydown", { key: "Enter" });
  await w.get("footer button").trigger("keydown", { key: "Enter" });
  assert.equal(w.emitted("choose"), undefined);
  await select("winui-blue");
  assert.equal(w.find('input[type="radio"]').exists(), false);
  await dialog.trigger("keydown", { key: "Enter" });
  assert.deepEqual(w.emitted("choose"), [[{ action: "tray", remember: true }]]);
  assert.equal(dialog.element.hasAttribute("open"), false);
  await w.setProps({ open: false });
  await select("indigo");
  await w.setProps({ open: true });
  assert.ok((w.findAll('input[type="radio"]')[0].element as HTMLInputElement).checked);
  await w.findAll('input[type="radio"]')[1].setValue();
  await dialog.trigger("keydown", { key: "Enter" });
  assert.deepEqual(w.emitted("choose")?.[1], [{ action: "quit", remember: false }]);
  await w.setProps({ mode: "active-task" });
  assert.equal(w.find("[role=radiogroup]").exists(), false);
  await dialog.trigger("keydown", { key: "Enter" });
  assert.equal(w.emitted("confirmActiveTask"), undefined);
  assert.equal(w.emitted("cancelActiveTask")?.length, 1);
});

test("停止和重启：不把取消变成可选业务动作；危险色、单强调、忙态和事件不随主题漂移", async t => {
  const { global, select } = await setup(t);
  const stop = mount(StopTaskConfirmDialog, { global, props: { open: true, busy: true, targetLabel: "甲" } });
  const restart = mount(RestartConfirmDialog, { global, props: { open: true, probe: null, actionLabel: "更新" } });
  const client = mount(ClientRestartDialog, { global, props: { open: true, mode: "lock", clientLabel: "甲", canRestartClient: true, forceFallback: true } });
  t.after(() => { stop.unmount(); restart.unmount(); client.unmount(); });
  for (const id of ["winui-blue", "indigo"]) {
    await select(id);
    const bar = id === "winui-blue";
    for (const w of [stop, restart, client]) {
      assert.equal(w.findAll("footer .ui-btn--filled").length, 1);
      assert.equal(w.find("[role=radiogroup]").exists(), false);
      assert.equal(w.findAll("footer .ui-btn--tone-error").length, 1);
    }
    assert.equal(restart.get("footer .ui-btn--filled").text(), "暂不重启");
    assert.deepEqual(client.findAll("footer button").map(b => b.text()), bar
      ? ["强制重启", "断开并清理", "取消"] : ["断开并清理", "取消", "强制重启"]);
    assert.ok(stop.findAll("footer button").every(b => (b.element as HTMLButtonElement).disabled));
    await stop.get("dialog").trigger("cancel");
    assert.equal(stop.emitted("cancel"), undefined);
    assert.equal(stop.get("footer .ui-btn--filled").text(), "正在停止…");
  }
  await stop.setProps({ busy: false });
  await stop.get("footer .ui-btn--filled").trigger("click");
  assert.equal(stop.emitted("confirm")?.length, 1);
  await client.get("footer .ui-btn--filled").trigger("click");
  assert.deepEqual(client.emitted("confirmRestart"), [[true]]);
  await client.setProps({ canRestartClient: false });
  assert.deepEqual(client.findAll("footer button").map(b => b.text()), ["断开并清理", "取消"]);
  await client.get("footer button").trigger("click");
  assert.equal(client.emitted("declineRestart")?.length, 1);
});

test("无品牌第三方包：确认布局、菜单选中指示、组件尺寸能够分别变化，卸载后就地回退", async t => {
  const { global, runtime } = await setup(t);
  const w = mount(ClosePromptDialog, { global, attachTo: document.body, props: { open: true, runningTaskCount: 0 } });
  const select = mount(UiSelect, { global, attachTo: document.body, props: { modelValue: "a", label: "位置",
    options: [{ label: "开始", value: "a" }, { label: "结束", value: "b" }] } });
  const multi = mount(UiMenuItem, { global, attachTo: document.body, props: { role: "menuitemcheckbox", checked: true } });
  const meta = mount(UiMenuItem, { global, props: { selected: true, role: "menuitemradio" },
    slots: { meta: "model-id" } });
  t.after(() => meta.unmount());
  assert.equal(meta.text(), "model-id");
  assert.equal(meta.attributes("aria-checked"), "true");
  assert.equal(meta.find(".ui-menu-item-check").exists(), false);
  const sheet = document.createElement("style");
  document.head.append(sheet);
  t.after(() => { sheet.remove(); w.unmount(); select.unmount(); multi.unmount(); });
  const dir = "tests/support/neutral-themes/paper-ink";
  const read = (file: string) => JSON.parse(fs.readFileSync(`${dir}/${file}.json`, "utf8"));
  const style = read("style");
  function load(menuIndicator: string, radius?: string) {
    const shared = { ...style.ui.shared, "--ui-dialog-radius": "9px" };
    if (radius) shared["--ui-confirm-radius"] = radius;
    else delete shared["--ui-confirm-radius"];
    const pack = compileDeclarativeThemePack({ ...read("manifest"), ...style, ui: { ...style.ui, shared },
      schemes: [read("schemes/indigo")], capabilities: { menuIndicator } });
    runtime.registerExternalThemes(pack.themes, [], [pack.stylePack!]);
    runtime.setTheme(pack.themes[0].id);
  }
  const surface = w.get("dialog").element;
  await select.get("button").trigger("click");
  const option = select.get('[aria-selected="true"]').element;
  const flatten = (css: string) => css.replace(/@layer\s+(?:tokens|components)\s*\{([\s\S]*)\}\s*$/, "$1");
  const components = flatten(fs.readFileSync("src/styles/components.css", "utf8"));
  async function verify(radius: string, height: string, indicator: string, choices: boolean) {
    await nextTick();
    const tokens = Array.from(document.head.querySelectorAll("style"))
      .find(el => el !== sheet && el.textContent?.includes("--ui-confirm-radius:"));
    assert.ok(tokens);
    sheet.textContent = flatten(tokens.textContent ?? "") + "\n" + components;
    assert.ok(w.get("dialog").element === surface);
    assert.ok(select.get('[aria-selected="true"]').element === option);
    assert.equal(w.find("[role=radiogroup]").exists(), choices);
    assert.equal(document.documentElement.dataset.menuIndicator, indicator);
    assert.equal(getComputedStyle(surface).borderRadius, radius);
    assert.equal(getComputedStyle(option).minHeight, height);
    assert.equal(getComputedStyle(select.get(".ui-menu-item-check").element).display, indicator === "check" ? "inline-flex" : "none");
    assert.equal(multi.attributes("aria-checked"), "true");
    assert.equal(getComputedStyle(multi.get(".ui-menu-item-checkbox-mark").element).display, "inline-flex");
  }
  await verify("8px", "34px", "bar", false);
  load("bar", style.ui.shared["--ui-confirm-radius"]);
  await verify("17px", "38px", "bar", true);
  load("check", style.ui.shared["--ui-confirm-radius"]);
  await verify("17px", "38px", "check", true);
  load("check");
  await verify("9px", "38px", "check", true);
  runtime.registerExternalThemes([], [], []);
  await verify("8px", "34px", "bar", false);
  await select.get('[aria-selected="false"]').trigger("click");
  assert.deepEqual(select.emitted("update:modelValue"), [["b"]]);
});
