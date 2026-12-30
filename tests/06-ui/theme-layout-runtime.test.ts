import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";
import { defineComponent, h } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { flushPromises, mount } from "@vue/test-utils";
import AppHeader from "../../src/components/AppHeader.vue";
import ConversationMessage from "../../src/components/ConversationMessage.vue";
import { createThemeRuntime } from "../../src/theme/plugin";
import { compileDeclarativeThemePack } from "../../shared/theme-schema";

after(closeSharedDomWindow);

// happy-dom 不解析 @layer，展开最外层后仍使用实际的选择器和编译产物。
const flatten = (css: string) => css.replace(/@layer\s+(?:tokens|components|layout)\s*\{([\s\S]*?\n)\}/, "$1");
const css = ["components", "layout", "chat"]
  .map(name => flatten(fs.readFileSync(`src/styles/${name}.css`, "utf8"))).join("\n");

test("不认识的主题可独立切换顶栏和阅读流；同一条消息切换布局并回退", async t => {
  const env = setupDomTestEnv();
  env.setFetchHandler(() => ({ themes: [], stylePacks: [], errors: [] }));
  const runtime = createThemeRuntime();
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: {} }] });
  await router.push("/");
  const preview = mount(defineComponent({
    setup: () => () => h("main", [
      h(AppHeader, { onOpenMcp() {}, onOpenQueue() {}, onOpenSearch() {} }),
      h("div", { class: "reader-stream" }, (["user", "model"] as const).map(role =>
        h(ConversationMessage, { message: { id: role, turnNumber: 1, role, text: "测试" }, forceThoughtExpanded: null }),
      )),
    ]),
  }), { attachTo: document.body, global: { plugins: [router, runtime] } });
  const sheet = document.createElement("style");
  document.head.append(sheet);
  t.after(() => { sheet.remove(); preview.unmount(); runtime.dispose(); env.cleanup(); });
  await flushPromises();
  const original = preview.get(".chat-turn-card--user").element;
  const snapshot = document.createElement("section");
  document.body.append(snapshot);
  t.after(() => snapshot.remove());
  function render() {
    const tokens = document.getElementById("ui-theme-tokens");
    assert.ok(tokens);
    sheet.textContent = flatten(tokens.textContent ?? "") + "\n" + css;
    assert.equal(preview.get(".chat-turn-card--user").element, original);
    // happy-dom 会缓存子节点对祖先属性选择器的 matches 结果。对同一 Vue 实例的
    // 当帧 DOM 取副本重新计算，不模拟根节点属性、变量或类名。
    snapshot.replaceChildren(preview.element.cloneNode(true));
  }
  const style = (selector: string) => getComputedStyle(snapshot.querySelector(selector)!);
  const pack = { schemaVersion: 3, kind: "style-pack", id: "layout-demo", name: "布局验证", seed: "#355FAD" };
  async function apply(headerChrome: string, turnLayout: string, ui?: unknown) {
    const compiled = compileDeclarativeThemePack({ ...pack, craft: { headerChrome, turnLayout }, ui });
    runtime.registerExternalThemes(compiled.themes, [], [compiled.stylePack!]);
    runtime.setTheme(compiled.themes[0].id);
    await flushPromises();
    assert.equal(runtime.activeThemeId.value, compiled.themes[0].id);
    render();
  }
  runtime.setPreference("light");
  // 相同的搜索入口在不同顶栏、返回按钮尺寸下保持自己的几何和材质。
  for (const [chrome, back] of [["seamless", 28], ["seamless", 44], ["elevated", 44]] as const) {
    await apply(chrome, "cards", {
      shared: { "--ui-action-back-size": `${back}px`, "--ui-search-trigger-height": "37px",
        "--ui-search-trigger-radius": "15px", "--ui-search-trigger-bg": "#EEFFEE" },
      light: {}, dark: {},
    });
    const trigger = style(".header-search-pill");
    assert.equal(trigger.height, "37px");
    assert.equal(trigger.borderTopLeftRadius, "15px");
    assert.equal(trigger.backgroundColor.toUpperCase(), "#EEFFEE");
  }
  await apply("seamless", "cards", {
    shared: {}, light: { "--ui-turn-user-bg": "#CCEEFF", "--ui-turn-model-bg": "#EEEEEE" }, dark: {},
  });
  assert.equal(style(".app-header").boxShadow, "none");
  assert.notEqual(style(".chat-turn-card--user").alignSelf, "flex-end");
  assert.equal(style(".chat-turn-card--user").backgroundColor.toUpperCase(), "#CCEEFF");
  assert.equal(style(".chat-turn-card--model").backgroundColor.toUpperCase(), "#EEEEEE");
  await apply("elevated", "bubble-stream", {
    shared: { "--ui-turn-bubble-radius": "23px" },
    light: { "--ui-turn-bubble-bg": "#DDEEFF" }, dark: { "--ui-turn-bubble-bg": "#123456" },
  });
  assert.notEqual(style(".app-header").boxShadow, "none");
  assert.equal(style(".chat-turn-card--user").alignSelf, "flex-end");
  assert.equal(style(".chat-turn-card--model").backgroundColor, "transparent");
  for (const [variant, color] of [["light", "#DDEEFF"], ["dark", "#123456"]] as const) {
    runtime.setPreference(variant);
    render();
    assert.equal(style(".chat-turn-card--user").borderTopLeftRadius, "23px");
    assert.equal(style(".chat-turn-card--user").backgroundColor.toUpperCase(), color);
  }
  runtime.registerExternalThemes([], [], []);
  render();
  assert.equal(style(".app-header").boxShadow, "none");
  assert.equal(style(".chat-turn-card--user").alignSelf, "flex-end");
  assert.notEqual(style(".chat-turn-card--user").borderTopLeftRadius, "23px");
});

test("阅读流槽位遵守作用域、版本和样式白名单", () => {
  const input = { kind: "style-pack", id: "demo", name: "测试", seed: "#1155AA" };
  const valid = { shared: { "--ui-turn-bubble-radius": "10px" }, light: {}, dark: {} };
  assert.throws(() => compileDeclarativeThemePack({ ...input, schemaVersion: 2, ui: valid }), /格式版本 3/);
  for (const ui of [
    { ...valid, light: valid.shared },
    { ...valid, dark: { "--ui-turn-bubble-bg": "url(test)" } },
    { ...valid, light: { "--ui-turn-bubble-border": "12px solid #123456" } },
    { ...valid, shared: { "--ui-turn-bubble-tail-radius": "-1px" } },
  ]) assert.throws(() => compileDeclarativeThemePack({ ...input, schemaVersion: 3, ui }), /ui\./);
});
