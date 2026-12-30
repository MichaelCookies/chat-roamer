import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";
import { defineComponent, h } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createThemeRuntime } from "../../src/theme/plugin";
import { compileDeclarativeThemePack } from "../../shared/theme-schema";
import { createInitialAppUpdateState } from "../../shared/updater";
import UpdateDialog from "../../src/components/UpdateDialog.vue";
import UiProgress from "../../src/components/ui/UiProgress.vue";
import UiSpinner from "../../src/components/ui/UiSpinner.vue";
import UiSwitch from "../../src/components/ui/UiSwitch.vue";
import UiSearchInput from "../../src/components/ui/UiSearchInput.vue";
import UiInput from "../../src/components/ui/UiInput.vue";

after(closeSharedDomWindow);
const pack = { schemaVersion: 3, kind: "style-pack", id: "cross-feedback", name: "交叉验证", seed: "#2862AE" };
const ui = (shared: Record<string, string>) => ({ shared, light: {}, dark: {} });

test("更新：未知总量不伪造进度，获得总量后从真正的 0% 开始", async t => {
  const env = setupDomTestEnv();
  env.setFetchHandler(() => ({ themes: [], stylePacks: [], errors: [] }));
  const runtime = createThemeRuntime();
  const state = createInitialAppUpdateState({
    currentVersion: "1.0.0", enabled: true, supported: true, allowPrereleaseChannel: true, receivePrerelease: false,
  });
  state.status = "downloading";
  const dialog = mount(UpdateDialog, { props: { open: true, state }, attachTo: document.body, global: { plugins: [runtime] } });
  t.after(() => { dialog.unmount(); runtime.dispose(); env.cleanup(); });
  await flushPromises();
  const bar = () => dialog.get('[role="progressbar"]');
  const original = bar().element;
  assert.equal(bar().attributes("aria-valuenow"), undefined);
  assert.equal(dialog.find(".update-progress-percent").exists(), false);
  assert.match(dialog.text(), /正在连接更新源/);
  await dialog.setProps({ state: { ...state, transferredBytes: 512 } });
  assert.match(dialog.text(), /已下载/);
  assert.doesNotMatch(dialog.text(), /正在连接更新源/);
  for (const value of [0, 1, 50, 99, 100]) {
    await dialog.setProps({ state: { ...state, totalBytes: 100, transferredBytes: value, progressPercent: value } });
    assert.equal(bar().element, original);
    assert.equal(bar().attributes("aria-valuenow"), String(value));
    assert.equal(dialog.get(".update-progress-percent").text(), `${value}%`);
    assert.equal((bar().get(".ui-progress-fill").element as HTMLElement).style.width, `${value}%`);
  }
  assert.equal(bar().find(".ui-progress-stop").exists(), false);
});

test("统计与任务不是同一件事：小占比不抬高，分段图没有进度语义", async t => {
  const env = setupDomTestEnv();
  const w = mount(UiProgress, { props: { kind: "meter", label: "占比", value: 0 } });
  t.after(() => { w.unmount(); env.cleanup(); });
  for (const [input, shown] of [[-1, 0], [0, 0], [0.25, 0.25], [101, 100]]) {
    await w.setProps({ value: input });
    assert.equal(w.attributes("role"), "meter");
    assert.equal(w.attributes("aria-valuenow"), String(shown));
    assert.equal((w.get(".ui-progress-fill").element as HTMLElement).style.width, `${shown}%`);
    assert.equal(w.find(".ui-progress-stop").exists(), false);
  }
  await w.setProps({ kind: "progress", value: NaN });
  assert.equal(w.attributes("aria-valuenow"), undefined);
  assert.equal((w.get(".ui-progress-fill").element as HTMLElement).style.width, "");
  await w.setProps({ segments: [{ key: "a", percent: 0 }, { key: "b", percent: 100 }] });
  assert.equal(w.attributes("role"), "img");
  assert.equal(w.attributes("aria-valuenow"), undefined);
  assert.equal((w.get(".ui-progress-segment").element as HTMLElement).style.width, "0%");
});

test("同一个陌生包：形变与细轨、圆环与粗轨独立组合，重新注册与卸载不重建控件", async t => {
  const env = setupDomTestEnv();
  env.setFetchHandler(() => ({ themes: [], stylePacks: [], errors: [] }));
  const runtime = createThemeRuntime();
  const w = mount(defineComponent({ setup: () => () => h("main", [
    h(UiProgress, { value: 35 }), h(UiSpinner), h(UiSpinner, { inline: true }),
    h(UiSwitch, { modelValue: true }), h(UiInput), h(UiSearchInput), h(UiSearchInput, { variant: "dialog" }),
  ]) }), { attachTo: document.body, global: { plugins: [runtime] } });
  const sheet = document.createElement("style");
  const copy = document.createElement("div");
  document.head.append(sheet);
  document.body.append(copy);
  t.after(() => { copy.remove(); sheet.remove(); w.unmount(); runtime.dispose(); env.cleanup(); });
  await flushPromises();
  const initial = w.get(".ui-progress-fill").element;
  // happy-dom 不解析 @layer，且会缓存祖先属性匹配：逐帧使用同一挂载的真实 DOM 副本。
  const flatten = (css: string) => css.replace(/@layer\s+(?:tokens|components)\s*\{([\s\S]*?\n)\}/, "$1");
  const styles = flatten(fs.readFileSync("src/styles/components.css", "utf8"));
  const style = (selector: string) => getComputedStyle(copy.querySelector(selector)!);
  async function render() {
    await flushPromises();
    assert.equal(w.get(".ui-progress-fill").element, initial);
    assert.equal(w.get(".ui-progress").attributes("aria-valuenow"), "35");
    assert.equal((w.get(".ui-switch-input").element as HTMLInputElement).checked, true);
    sheet.textContent = flatten(document.getElementById("ui-theme-tokens")!.textContent!) + "\n" + styles;
    copy.replaceChildren(w.element.cloneNode(true));
  }
  for (const [loadingIndicator, progressTrackHeight, radius] of [["morph", 1, 9], ["ring", 16, 17]] as const) {
    const c = compileDeclarativeThemePack({ ...pack, capabilities: { loadingIndicator },
      craft: { progressTrackHeight, searchRadius: radius, controlRadius: 3 },
      ui: ui({ "--ui-field-radius": "11px", "--ui-search-dialog-radius": "6px", "--ui-progress-fill-height": "5px",
        "--ui-progress-gap": "2px", "--ui-progress-stop-size": "5px", "--ui-switch-width": "55px" }),
    });
    runtime.registerExternalThemes(c.themes, [], [c.stylePack!]);
    runtime.setTheme(c.themes[0].id);
    await render();
    for (const selector of [".ui-spinner", ".ui-inline-spinner"]) {
      assert.equal(style(`${selector} .ui-progress-ring-arc`).display === "none", loadingIndicator === "morph");
      assert.equal(style(`${selector} .ui-loading-shape`).display === "none", loadingIndicator === "ring");
    }
    assert.equal(style(".ui-progress-track").height, `${progressTrackHeight}px`);
    assert.equal(style(".ui-progress-fill").height, "5px");
    assert.equal(style(".ui-progress-fill").width, "35%");
    assert.ok(["", "0", "0px", "auto"].includes(style(".ui-progress-fill").minWidth));
    assert.ok(["", "0", "0px"].includes(style(".ui-progress-track").minWidth));
    assert.equal(style(".ui-progress-fill").flexShrink, "0");
    assert.equal(style(".ui-switch-input").width, "55px");
    assert.equal(style(".ui-input").borderTopLeftRadius, "11px");
    assert.equal(style(".ui-search-input").borderTopLeftRadius, `${radius}px`);
    assert.equal(style('.ui-search-input[data-ui-variant="dialog"]').borderTopLeftRadius, "6px");
  }
  runtime.registerExternalThemes([], [], []);
  await render();
  assert.equal(style(".ui-loading-shape").display, "none");
  assert.equal(style(".ui-progress-track").height, "1px");
  assert.equal(style(".ui-switch-input").width, "40px");
});

test("新能力只接受已登记的表现和合法尺寸，不允许旧格式越权或注入", () => {
  for (const overrides of [
    { capabilities: { loadingIndicator: "vendor-pack" } },
    { schemaVersion: 2, capabilities: { loadingIndicator: "ring" } },
    { schemaVersion: 2, ui: ui({ "--ui-meter-height": "7px" }) },
    { ui: ui({ "--ui-switch-width": "1px" }) },
    { ui: ui({ "--ui-progress-fill-height": "17px" }) },
    { ui: ui({ "--ui-progress-gap": "-5px" }) },
    { ui: ui({ "--ui-spinner-size": "24px;display:none" }) },
    { ui: ui({ "--ui-search-dialog-radius": "var(--ui-field-radius)" }) },
    { ui: { shared: {}, light: { "--ui-switch-height": "24px" }, dark: {} } },
  ]) assert.throws(() => compileDeclarativeThemePack({ ...pack, ...overrides }), /capabilities|格式版本|令牌/);
});
