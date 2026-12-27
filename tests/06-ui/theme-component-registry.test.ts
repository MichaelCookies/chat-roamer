import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  THEME_COMPONENT_REGISTRY,
  ThemeComponentContractError,
  collectVueTemplateViolations,
  extractDefinedCssClasses,
  resolveUiComponentAttrs,
  validateComponentRegistryTokens,
  validateDockCssHeightConsistency,
  validateUiComponentCssClasses,
  validateUiDirectoryRegistry,
  validateVueTemplateGovernance,
} from "../../shared/theme-components";

const ROOT = process.cwd();

function loadDefinedCssClasses(): Set<string> {
  const stylesDir = path.join(ROOT, "src/styles");
  const cssFiles = fs
    .readdirSync(stylesDir)
    .filter((name) => name.endsWith(".css"))
    .map((name) => fs.readFileSync(path.join(stylesDir, name), "utf8"));
  return extractDefinedCssClasses(cssFiles);
}

function listVueFiles(dir: string): string[] {
  const fullDir = path.join(ROOT, dir);
  if (!fs.existsSync(fullDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    const full = path.join(fullDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listVueFiles(path.relative(ROOT, full)));
    } else if (entry.name.endsWith(".vue")) {
      results.push(full);
    }
  }
  return results;
}

test("主题引擎组件管理模块：32 个标准 Ui* 组件令牌与 CSS 类名均真实存在且与目录双向闭合", () => {
  validateComponentRegistryTokens();

  const uiDir = path.join(ROOT, "src/components/ui");
  const uiFiles = fs.readdirSync(uiDir).filter((name) => name.endsWith(".vue"));
  validateUiDirectoryRegistry(uiFiles);
  assert.equal(uiFiles.length, Object.keys(THEME_COMPONENT_REGISTRY).length);

  const definedClasses = loadDefinedCssClasses();
  for (const fileName of uiFiles) {
    const rel = `src/components/ui/${fileName}`;
    const src = fs.readFileSync(path.join(uiDir, fileName), "utf8");
    validateUiComponentCssClasses(rel, src, definedClasses);
  }

  const btnAttrs = resolveUiComponentAttrs("button", {
    variant: "text",
    size: "sm",
    tone: "primary",
  });
  assert.deepEqual(btnAttrs, {
    "data-ui": "button",
    "data-ui-variant": "text",
    "data-ui-size": "sm",
    "data-ui-tone": "primary",
  });
});

test("全站业务层组件治理逐文件扫描（任何手搓野生组件或退回硬编码 H5+CSS 均独立失败）", async (t) => {
  const stylesDir = path.join(ROOT, "src/styles");
  const cssMap = Object.fromEntries(
    fs
      .readdirSync(stylesDir)
      .filter((name) => name.endsWith(".css"))
      .map((name) => [name, fs.readFileSync(path.join(stylesDir, name), "utf8")]),
  );
  validateDockCssHeightConsistency(cssMap);

  const businessVueFiles = [
    path.join(ROOT, "src/App.vue"),
    ...listVueFiles("src/pages"),
    ...listVueFiles("src/components").filter(
      (file) => !file.replace(/\\/g, "/").includes("/src/components/ui/"),
    ),
  ];
  assert.ok(businessVueFiles.length >= 40);

  const definedClasses = loadDefinedCssClasses();
  let failedCount = 0;
  for (const file of businessVueFiles) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    const src = fs.readFileSync(file, "utf8");
    const violations = collectVueTemplateViolations(rel, src, definedClasses);
    if (violations.length > 0) {
      failedCount += 1;
      await t.test(`治理违规: ${rel}`, () => {
        if (violations.length === 1) throw violations[0];
        throw new ThemeComponentContractError(
          violations[0].code,
          `发现 ${violations.length} 处组件治理违规:\n${violations.map((v) => `  - ${v.message}`).join("\n")}`,
        );
      });
    }
  }
  assert.equal(failedCount, 0, `共发现 ${failedCount} 个违反主题组件治理契约的业务文件`);
});

test("负向单元校验：9 类野生组件 / 退回硬编码 H5+CSS / 逃生舱 / 非法变体均当场抛错", () => {
  // 1. 业务页面退回手搓裸 <button> + 原语类
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/pages/SourceOverviewPage.vue",
        '<template><div><button class="md3e-btn md3e-btn--text">野生按钮</button></div></template>',
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_RAW_HTML_CONTROL",
  );

  // 2. 业务组件手搓裸 <input> / <textarea> / <dialog> / <select>
  for (const rawSnippet of [
    '<template><input class="wild-input" /></template>',
    '<template><textarea class="wild-ta"></textarea></template>',
    '<template><dialog class="wild-dlg"></dialog></template>',
    '<template><select><option>wild</option></select></template>',
  ]) {
    assert.throws(
      () => validateVueTemplateGovernance("src/components/WildSample.vue", rawSnippet),
      (err: unknown) =>
        err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_RAW_HTML_CONTROL",
    );
  }

  // 3. 业务组件私建 <style> 块手搓样式
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/WildStyled.vue",
        '<template><div>ok</div></template><style scoped>.wild { color: red; }</style>',
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_BUSINESS_STYLE_BLOCK",
  );

  // 4. 业务组件使用 unstyled 逃生舱
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/WildEscape.vue",
        '<template><UiButton unstyled class="my-hack">逃生舱</UiButton></template>',
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_UNSTYLED_ESCAPE_HATCH",
  );

  // 5. 业务组件退回受管原语 CSS 类名（md3e-card / md3e-badge / md3e-switch）
  for (const rawClassSnippet of [
    '<template><div class="md3e-card md3e-card--shape-xl">退回卡片</div></template>',
    '<template><span class="md3e-badge">退回徽章</span></template>',
    '<template><label class="md3e-switch">退回开关</label></template>',
  ]) {
    assert.throws(
      () => validateVueTemplateGovernance("src/components/WildClass.vue", rawClassSnippet),
      (err: unknown) =>
        err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_RAW_PRIMITIVE_CLASS",
    );
  }

  // 6. 业务组件内联硬编码颜色/阴影
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/WildInline.vue",
        '<template><div style="background: #2563eb; box-shadow: 0 4px 12px rgba(0,0,0,0.2)">硬编码</div></template>',
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_INLINE_HARDCODED_STYLE",
  );

  // 7. 业务组件用原生 <div> 直接绑定 @click="..."
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/WildClickDiv.vue",
        '<template><div class="wild-box" @click="doSomething">伪按钮</div></template>',
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_RAW_CLICKABLE_ELEMENT",
  );

  // 8. 业务模板直接调用未注册的 <UiWildCard />，或 src/components/ui/ 混入黑户文件 / 缺失文件
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/WildUse.vue",
        '<template><UiWildCard>未注册</UiWildCard></template>',
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "UNREGISTERED_UI_COMPONENT",
  );
  const realUiFiles = fs
    .readdirSync(path.join(ROOT, "src/components/ui"))
    .filter((name) => name.endsWith(".vue"));
  assert.throws(
    () => validateUiDirectoryRegistry([...realUiFiles, "UiWildHack.vue"]),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "UNREGISTERED_UI_COMPONENT",
  );
  assert.throws(
    () => validateUiDirectoryRegistry(realUiFiles.filter((name) => name !== "UiButton.vue")),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "REGISTRY_FILE_MISMATCH",
  );

  // 9. 运行时未注册组件 ID 与非法变体直接抛错拒绝渲染
  assert.throws(
    () => resolveUiComponentAttrs("wild-widget", {}),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "UNREGISTERED_UI_COMPONENT",
  );
  assert.throws(
    () => resolveUiComponentAttrs("button", { variant: "wild-pill" }),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "INVALID_UI_VARIANT",
  );

  // 10. 受管组件映射到未在 src/styles/*.css 定义的幽灵类名，或 bare 变体缺失/引用死类名必须报错
  const definedClasses = loadDefinedCssClasses();
  assert.throws(
    () =>
      validateUiComponentCssClasses(
        "src/components/ui/UiChip.vue",
        `<template><button :class="[variant === 'ref' ? 'ref-pill-trigger' : 'md3e-chip']"><slot /></button></template>`,
        definedClasses,
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "UNDEFINED_UI_CSS_CLASS",
  );
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/WildBare.vue",
        '<template><UiButton variant="bare" class="phantom-wild-trigger">幽灵按钮</UiButton></template>',
        definedClasses,
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "UNDEFINED_UI_CSS_CLASS",
  );
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/WildBareNoClass.vue",
        '<template><UiButton variant="bare">无类裸奔</UiButton></template>',
        definedClasses,
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "UNDEFINED_UI_CSS_CLASS",
  );

  // 11. 禁止业务组件用 var(--m3-...) 内联 style/:style 或 <script> 拼字符串手搓卡片/提示条外壳
  for (const wildSurfaceSnippet of [
    '<template><div role="status" style="padding: 8px 12px; border-radius: var(--m3-shape-md); background-color: var(--m3-error-container); border: 1px solid var(--m3-error)">手搓警告条</div></template>',
    `<template><div :style="{ borderColor: 'var(--m3-outline-variant)' }">手搓动态边框</div></template>`,
    '<template><UiCard selectable style="border-radius: var(--m3-shape-md)">覆盖圆角</UiCard></template>',
    `<script setup lang="ts">\nconst boxStyle = "padding: 14px; border-radius: var(--m3-shape-lg); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant)";\n</script>\n<template><article :style="boxStyle">绕过门禁卡片</article></template>`,
  ]) {
    assert.throws(
      () => validateVueTemplateGovernance("src/components/WildSurfaceBox.vue", wildSurfaceSnippet),
      (err: unknown) =>
        err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_INLINE_SURFACE_CHROME",
    );
  }
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/WildScriptShadow.vue",
        `<script setup lang="ts">\nconst s = "box-shadow: 0 4px 12px rgba(0,0,0,0.2)";\n</script>\n<template><div :style="s">绕过阴影</div></template>`,
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_INLINE_HARDCODED_STYLE",
  );

  // 12. 悬浮底栏 (.reader-floating-dock) 次要动作加边框、多主按钮与控件高度失配负向破坏校验
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/reader/ReaderFloatingDock.vue",
        '<template><div class="reader-floating-dock"><UiButton variant="tonal" tone="neutral">引用并新建对话</UiButton><UiButton variant="fab">继续提问</UiButton></div></template>',
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_DOCK_BORDERED_SECONDARY",
  );
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/reader/ReaderFloatingDock.vue",
        '<template><div class="reader-floating-dock"><UiButton variant="outlined">引用并新建对话</UiButton><UiButton variant="fab">继续提问</UiButton></div></template>',
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "FORBIDDEN_DOCK_BORDERED_SECONDARY",
  );
  assert.throws(
    () =>
      validateVueTemplateGovernance(
        "src/components/reader/ReaderFloatingDock.vue",
        '<template><div class="reader-floating-dock"><UiButton variant="filled">主按钮一</UiButton><UiButton variant="fab">主按钮二</UiButton></div></template>',
      ),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "DUPLICATE_DOCK_PRIMARY_CTA",
  );
  assert.throws(
    () =>
      validateDockCssHeightConsistency({
        "chat.css": ".reader-floating-dock .md3e-btn { height: var(--ui-dock-btn-height); } .reader-floating-fab { height: 38px; }",
      }),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "DOCK_HEIGHT_MISMATCH",
  );
  assert.throws(
    () =>
      validateDockCssHeightConsistency({
        "fluent2.css": "html[data-control-chrome=\"fluent\"] .reader-floating-toolbar .md3e-btn--sm { height: var(--ui-btn-sm-min-height); }",
      }),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "DOCK_HEIGHT_MISMATCH",
  );
});
