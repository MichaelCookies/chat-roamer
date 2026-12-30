import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { compileDeclarativeThemePack } from "../../shared/theme-schema";
import { compileThemeTokenPayload, fallbackTheme } from "../../shared/theme";
import { createThemeRuntime } from "../../src/theme/plugin";
import UiButton from "../../src/components/ui/UiButton.vue";
import UiCard from "../../src/components/ui/UiCard.vue";

after(closeSharedDomWindow);

const spec = {
  schemaVersion: 3, kind: "style-pack", id: "lighthouse", name: "灯塔", seed: "#266299",
  capabilities: { pointLight: true, pointLightTargets: ["dock"] },
  ui: {
    shared: { "--ui-dock-bar-radius": "23px", "--ui-rail-gap": "7px", "--ui-light-size": "96px" },
    light: { "--ui-light-color": "#2255AA44" }, dark: { "--ui-light-color": "#FFFFFF55" },
  },
};

test("未知包可单独配置悬浮层和光色；不允许任意选择器、危险样式或越界几何", () => {
  const [theme] = compileDeclarativeThemePack(spec).themes;
  const tokens = compileThemeTokenPayload(theme);
  assert.equal(tokens.shared["--ui-dock-bar-radius"], "23px");
  assert.equal(tokens.light["--ui-light-color"], "#2255AA44");
  assert.equal(tokens.dark["--ui-light-color"], "#FFFFFF55");
  assert.equal(tokens.shared["--ui-btn-radius"], compileThemeTokenPayload(fallbackTheme).shared["--ui-btn-radius"]);
  for (const pointLightTargets of [["body"], ["dock", "dock"], ["card"], "dock", [], ["rail", 1]]) {
    assert.throws(() => compileDeclarativeThemePack({ ...spec, capabilities: { pointLight: true, pointLightTargets } }), /pointLightTargets/);
  }
  for (const shared of [{ "--ui-light-size": "999px" }, { "--ui-rail-gap": "80px" },
    { "--ui-rail-backdrop": "blur(5px) url(x)" }, { "--light-x": "1px" }, { "--ui-dock-bar-gap": "-8px" }]) {
    assert.throws(() => compileDeclarativeThemePack({ ...spec, ui: { ...spec.ui, shared } }), /ui.shared/);
  }
  for (const schemaVersion of [1, 2]) {
    assert.throws(() => compileDeclarativeThemePack({ ...spec, schemaVersion }), /版本/);
    assert.throws(() => compileDeclarativeThemePack({ ...spec, schemaVersion, ui: undefined }), /版本/);
  }
});

test("旧格式的导航与顶栏布局仍可导入，新格式不从布局猜材质", () => {
  const craft = { navChrome: "rail-pill", headerChrome: "elevated", backdropBlur: 0, borderWidth: 0 };
  const load = (schemaVersion: number) => compileThemeTokenPayload(compileDeclarativeThemePack({
    schemaVersion, kind: "style-pack", id: "vintage", name: "旧配置", seed: "#3E5777", craft,
  }).themes[0]);
  const old = load(2);
  assert.equal(old.shared["--ui-action-back-size"], "40px");
  assert.equal(old.light["--ui-rail-item-active-bg"], "var(--sys-secondary-container)");
  assert.equal(old.shared["--ui-dock-bar-backdrop"], "none");
  assert.equal(load(3).shared["--ui-action-back-size"], compileThemeTokenPayload(fallbackTheme).shared["--ui-action-back-size"]);
});

test("同一 Vue 实例：点光只跟随声明的表面，取消、失焦、切换、卸载和销毁均不遗留触点", async t => {
  const env = setupDomTestEnv();
  env.setFetchHandler(() => ({ themes: [], stylePacks: [], errors: [] }));
  const runtime = createThemeRuntime();
  const panel = mount(defineComponent({
    setup: () => () => h("section", [
      h("div", { "data-ui-optic": "dock" }, [h(UiButton, {}, () => "轮次")]),
      h("aside", { "data-ui-optic": "rail" }), h(UiCard, {}, () => "普通内容"),
    ]),
  }), { attachTo: document.body, global: { plugins: [runtime] } });
  t.after(() => { runtime.dispose(); panel.unmount(); env.cleanup(); });
  await flushPromises();
  const dock = panel.get("div[data-ui-optic]").element as HTMLElement;
  dock.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 50);
  const button = panel.get("button").element;
  const rail = panel.get("aside").element;
  rail.getBoundingClientRect = () => new window.DOMRect(0, 0, 50, 200);
  const card = panel.get('[data-ui="card"]').element;
  const load = (roles: string[], on = true) => {
    const pkg = compileDeclarativeThemePack({ ...spec, capabilities: { pointLight: on, pointLightTargets: roles } });
    runtime.registerExternalThemes(pkg.themes, [], [pkg.stylePack!]);
    runtime.setTheme(pkg.themes[0].id);
  };
  const fire = (target: Element, type = "pointermove", pointerType = "mouse") =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 28, clientY: 19, pointerType }));
  const off = () => {
    assert.equal(document.querySelector("[data-light-state]"), null);
    assert.equal(dock.style.getPropertyValue("--light-x"), "");
    assert.equal(dock.style.getPropertyValue("--light-y"), "");
  };
  fire(button); off();
  load(["dock"]);
  fire(card); fire(rail); off();
  fire(button);
  assert.equal(dock.dataset.lightState, "hover");
  assert.equal(dock.style.getPropertyValue("--light-x"), "28px");
  fire(button, "pointerdown"); assert.equal(dock.dataset.lightState, "press");
  fire(button, "pointerup"); assert.equal(dock.dataset.lightState, "hover");
  fire(button, "pointerout"); off();
  fire(button, "pointerdown", "touch"); fire(button, "pointerup", "touch"); off();
  fire(button);
  const touch = (type: string, pointerId: number) => button.dispatchEvent(new PointerEvent(type, {
    bubbles: true, clientX: 70, clientY: 14, pointerType: "touch", pointerId,
  }));
  touch("pointerdown", 2); touch("pointerup", 3);
  assert.equal(dock.dataset.lightState, "press");
  touch("pointerup", 2); off();
  fire(button, "pointerdown"); fire(button, "pointercancel"); off();
  fire(button); button.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 203 })); off();
  fire(button); window.dispatchEvent(new window.Event("blur")); off();
  fire(button); load(["rail"]); off();
  fire(button); off();
  fire(rail); assert.equal(rail.getAttribute("data-light-state"), "hover");
  load(["rail"], false); fire(rail); off();
  load(["dock"]); fire(button); runtime.registerExternalThemes([], [], []); fire(button); off();
  assert.equal(runtime.activeTheme.value.id, fallbackTheme.id);
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = false;
  Object.defineProperty(media, "matches", { get: () => reduced });
  const matchMedia = window.matchMedia;
  window.matchMedia = query => query.includes("prefers-reduced-motion") ? media : matchMedia.call(window, query);
  t.after(() => { window.matchMedia = matchMedia; });
  load(["dock"]); fire(button);
  assert.equal(dock.dataset.lightState, "hover");
  reduced = true;
  media.dispatchEvent(new window.Event("change"));
  off(); fire(button, "pointerdown"); off();
  reduced = false;
  fire(button); assert.equal(dock.dataset.lightState, "hover");
  runtime.dispose(); fire(button); off();
});
