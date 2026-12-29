import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";
import { defineComponent, h, nextTick, ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { assembleThemeCatalog, fallbackTheme } from "../../shared/theme";
import { compileDeclarativeThemePack } from "../../shared/theme-schema";
import { useTheme } from "../../src/theme/plugin";
import UiButton from "../../src/components/ui/UiButton.vue";
import UiFlyout from "../../src/components/ui/UiFlyout.vue";
import UiCard from "../../src/components/ui/UiCard.vue";
import UiSegmented from "../../src/components/ui/UiSegmented.vue";

after(closeSharedDomWindow);

// happy-dom 不解析 @layer。只展开实际样式的外层，不重写选择器、声明或 var()；
// 这里检验三个组件的令牌消费，不对浏览器层叠顺序、动效或像素作结论。
function unlayer(css: string) {
  return css.replace(/@layer\s+(?:tokens|components|layout)\s*\{([\s\S]*)\}\s*$/, "$1");
}

const dir = "tests/support/neutral-themes/paper-ink";

function readJson(file: string) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

test("主题切片：同一组 Vue 实例跨主题切换、目录刷新和零包回退", async t => {
  const env = setupDomTestEnv();
  t.after(() => env.cleanup());
  // 目录来自 tasks.mjs 本轮构建；只替代 HTTP 传输，不替换运行时、令牌编译或真实组件。
  const catalog = assembleThemeCatalog(readJson("dist/themes/index.json"));
  env.setFetchHandler(url => url === "/api/themes" ? { ...catalog, errors: [] } : undefined);
  let theme!: ReturnType<typeof useTheme>;
  const selected = ref("a");
  const clicks = { button: 0, card: 0, changes: 0 };
  const options = [
    { label: "甲", value: "a" }, { label: "乙", value: "b" }, { label: "丙", value: "c", disabled: true },
  ];
  const wrapper = mount(defineComponent({
    setup() {
      theme = useTheme();
      return () => h("section", [
        h(UiButton, { onClick: () => clicks.button++ }, () => "确定"),
        h("div", { role: "toolbar", class: "reader-floating-toolbar" }, [
          h(UiButton, { variant: "text", class: "reader-toolbar-icon-btn" }, () => "刷新"),
          h(UiFlyout, { open: true }, {
            anchor: () => h(UiButton, { variant: "text", class: "toolbar-anchor" }, () => "显示"),
            default: () => h(UiButton, { class: "menu-action" }, () => "确认"),
          }),
        ]),
        h(UiCard, { as: "button", interactive: true, onClick: () => clicks.card++ }, () => "卡片"),
        h(UiSegmented, { options, label: "切换", modelValue: selected.value,
          "onUpdate:modelValue": (value: string) => { clicks.changes++; selected.value = value; },
        }),
      ]);
    },
  }), { attachTo: document.body });
  t.after(() => { wrapper.unmount(); theme.dispose(); });
  await flushPromises();
  assert.deepEqual(theme.stylePacks.value.map(p => p.id), catalog.stylePacks.map(p => p.id));
  const nodes = () => ["button", "card", "segmented"].map(id => wrapper.get(`[data-ui="${id}"]`).element);
  const original = nodes();
  const items = () => wrapper.get('[data-ui="segmented"]').findAll("button");
  const componentCss = ["components", "chat"]
    .map(file => unlayer(fs.readFileSync(`src/styles/${file}.css`, "utf8"))).join("\n");
  const sheet = document.createElement("style");
  document.head.append(sheet);
  t.after(() => sheet.remove());
  function renderStyles() {
    const tokens = Array.from(document.head.querySelectorAll("style"))
      .find(el => el !== sheet && el.textContent?.includes("--ui-btn-radius:"));
    assert.ok(tokens, "主题运行时没有注入组件令牌");
    sheet.textContent = unlayer(tokens.textContent ?? "") + "\n" + componentCss;
    return nodes().map(node => getComputedStyle(node).borderRadius);
  }
  function assertStable(id: string) {
    assert.equal(theme.activeThemeId.value, id);
    assert.equal(theme.activeTheme.value.id, id);
    assert.equal(document.documentElement.dataset.themeId, id);
    nodes().forEach((node, i) => assert.ok(node === original[i], "切换主题不能重建控件"));
    assert.equal(items()[0].attributes("aria-pressed"), String(selected.value === "a"));
    assert.equal(items()[1].attributes("aria-pressed"), String(selected.value === "b"));
    assert.equal(items()[2].element.disabled, true);
  }

  await t.test("切换每个内置包及明暗模式，保留选择、禁用态与单次事件语义", async () => {
    const expectedByPack = new Map([
      ["winui3", ["4px", "8px", "6px"]],
      ["material-you", ["24px", "24px", "0px"]],
    ]);
    const states = catalog.stylePacks.map(p => p.defaultThemeId);
    if (!states.length) states.push(fallbackTheme.id);
    for (const id of states) {
      theme.setTheme(id);
      for (const mode of ["light", "dark"] as const) {
        theme.setPreference(mode);
        await nextTick();
        assertStable(id);
        assert.equal(document.documentElement.dataset.themeVariant, mode);
        const radii = renderStyles();
        assert.ok(radii.every(Boolean), `控件未消费圆角令牌：${JSON.stringify(radii)}`);
        const expected = expectedByPack.get(theme.surfaceStyle.value);
        if (expected) assert.deepEqual(radii, expected, "保留各内置主题的实际圆角差异");
        const before = { ...clicks };
        await wrapper.get('[data-ui="button"]').trigger("click");
        await wrapper.get('[data-ui="card"]').trigger("click");
        await items()[2].trigger("click");
        assert.equal(clicks.changes, before.changes);
        const next = selected.value === "a" ? 1 : 0;
        await items()[next].trigger("click");
        assert.equal(selected.value, options[next].value);
        assert.deepEqual(clicks, { button: before.button + 1, card: before.card + 1, changes: before.changes + 1 });
        assertStable(id);
      }
    }
  });

  await t.test("移除正使用的包后不再显示它，最后一个包消失仍可操作", async () => {
    for (const pack of catalog.stylePacks) {
      theme.registerExternalThemes(catalog.themes, [], catalog.stylePacks);
      theme.setTheme(pack.defaultThemeId);
      assertStable(pack.defaultThemeId);
      const remaining = catalog.stylePacks.filter(p => p.id !== pack.id);
      const themes = catalog.themes.filter(p => p.targetStyle !== pack.id);
      theme.registerExternalThemes(themes, [], remaining);
      await nextTick();
      assertStable(themes.find(t => t.id === "winui-blue")?.id ?? fallbackTheme.id);
      assert.deepEqual(renderStyles(), ["4px", "8px", "6px"]);
    }
    theme.registerExternalThemes([], [], []);
    await nextTick();
    assertStable(fallbackTheme.id);
    assert.ok(renderStyles().every(Boolean));
    const before = clicks.button;
    await wrapper.get('[data-ui="button"]').trigger("click");
    assert.equal(clicks.button, before + 1);
  });

  await t.test("只改包 ID，三个组件的实际圆角不能改变", async () => {
    // 不加载这些 ID 对应的真实包；清单、色种一模一样，且均未指定任何样式。
    const radii = async (id: string) => {
      const pack = compileDeclarativeThemePack({
        ...readJson(`${dir}/manifest.json`), id, schemes: [readJson(`${dir}/schemes/indigo.json`)],
      });
      assert.ok(pack.stylePack);
      // 先退回零包，避免同 scheme.id 和 revision 命中前一次 CSS 缓存。
      theme.registerExternalThemes([], [], []);
      await nextTick();
      theme.registerExternalThemes(pack.themes, [], [pack.stylePack]);
      theme.setTheme("paper-ink-indigo");
      await nextTick();
      assert.equal(theme.surfaceStyle.value, id);
      assertStable("paper-ink-indigo");
      return renderStyles();
    };
    const control = await radii("neutral-control");
    assert.ok(control.every(Boolean));
    for (const id of ["another-control", ...catalog.stylePacks.map(p => p.id)]) {
      assert.deepEqual(await radii(id), control, `只改包 ID 为 ${id}，控件外观就变了`);
    }
  });

  await t.test("同一包同一配色 ID 重新加载，声明变化必须生效；撤销声明要清掉旧值", async () => {
    const style = readJson(`${dir}/style.json`);
    theme.registerExternalThemes([], [], []);
    let first = true;
    const update = async (radius: string | undefined, enabled: boolean, toolbarRadius?: string) => {
      const shared = { ...style.ui.shared };
      if (toolbarRadius) shared["--ui-btn-toolbar-radius"] = toolbarRadius;
      if (radius === undefined) delete shared["--ui-btn-radius"];
      else shared["--ui-btn-radius"] = radius;
      const pack = compileDeclarativeThemePack({
        ...readJson(`${dir}/manifest.json`),
        schemes: [readJson(`${dir}/schemes/indigo.json`)],
        ui: { ...style.ui, shared },
        capabilities: { pointLight: enabled },
      });
      assert.ok(pack.stylePack);
      // 刻意让版本相同：目录刷新不能复用另一个对象的 CSS。
      theme.registerExternalThemes(pack.themes, [], [pack.stylePack]);
      // 只有第一次需要主动选择；刷新同一包不能要求用户再点一次。
      if (first) {
        theme.setTheme("paper-ink-indigo");
        first = false;
      }
      await nextTick();
      assertStable("paper-ink-indigo");
      assert.equal(document.documentElement.dataset.pointLight, String(enabled));
      const rendered = renderStyles();
      const toolbar = wrapper.get(".reader-toolbar-icon-btn").element;
      assert.equal(getComputedStyle(toolbar).borderRadius, toolbarRadius ?? rendered[0],
        "工具栏有声明时单独生效，无声明时继承当前按钮；业务页不能自行覆盖");
      assert.equal(getComputedStyle(wrapper.get(".toolbar-anchor").element).borderRadius, toolbarRadius ?? rendered[0]);
      assert.equal(getComputedStyle(wrapper.get(".menu-action").element).borderRadius, rendered[0],
        "工具栏触发的菜单不属于工具栏按钮，不能继承其特殊圆角");
      return rendered;
    };
    const original = await update(undefined, false);
    assert.deepEqual(await update("7px", false), ["7px", "13px", "11px"]);
    assert.deepEqual(await update("19px", false), ["19px", "13px", "11px"]);
    assert.deepEqual(await update("19px", false, "3px"), ["19px", "13px", "11px"]);
    assert.deepEqual(await update("19px", true), ["19px", "13px", "11px"]);
    assert.deepEqual(await update(undefined, false), original);
  });

  await t.test("新增纸墨样包：三个控件按包声明取值，切换明暗后卡面变化，卸载不残留", async () => {
    theme.registerExternalThemes([], [], []);
    theme.setPreference("dark");
    await nextTick();
    const pack = compileDeclarativeThemePack({
      ...readJson(`${dir}/manifest.json`), ...readJson(`${dir}/style.json`),
      schemes: [readJson(`${dir}/schemes/indigo.json`)],
    });
    assert.ok(pack.stylePack);
    const baseline = renderStyles();
    const baselineBg = getComputedStyle(original[1]).backgroundColor;
    theme.registerExternalThemes(pack.themes, [], [pack.stylePack]);
    theme.setSurfaceStyle(pack.stylePack.id);
    for (const mode of ["light", "dark"] as const) {
      theme.setPreference(mode);
      await nextTick();
      assertStable("paper-ink-indigo");
      assert.deepEqual(renderStyles(), ["7px", "13px", "11px"]);
      const expected = mode === "light" ? "#FCFAF6" : "#202329";
      assert.equal(getComputedStyle(original[1]).backgroundColor.toUpperCase(), expected);
    }
    theme.registerExternalThemes([], [], []);
    await nextTick();
    assertStable(fallbackTheme.id);
    assert.deepEqual(renderStyles(), baseline);
    assert.equal(getComputedStyle(original[1]).backgroundColor, baselineBg);
  });
});
