import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { parse } from "vue/compiler-sfc";
import { parseThemeJsoncObject } from "../../core/theme-pack-fs";

// 迁移单元和全站退出条件分开。不要为了迁移部分控件，把全站违规写进豁免清单。
const slice = ["UiButton", "UiCard", "UiSegmented", "UiDialog", "UiFlyout", "UiMenuItem", "UiSelect",
  "UiProgress", "UiSpinner", "UiSearchInput", "UiSwitch"];
const legacyNaming = /md\d+e|--m\d+-/i;
const stylePacks = fs.readdirSync("themes", { withFileTypes: true })
  .filter(entry => entry.isDirectory() && !entry.name.startsWith("."))
  .map(entry => entry.name)
  .filter(id => {
    const manifest = `themes/${id}/manifest.json`;
    return fs.existsSync(manifest) &&
      parseThemeJsoncObject(fs.readFileSync(manifest, "utf8"), manifest).kind === "style-pack";
  });

function checkFindings(issues: string[]) {
  // 不把全站源码或几千条匹配交给 assert 生成 diff。
  if (issues.length) assert.fail(`${issues.length} 项：\n${issues.slice(0, 8).join("\n")}`);
}

function* sources(dir: string): Generator<string> {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = `${dir}/${ent.name}`;
    if (ent.isDirectory()) yield* sources(file);
    else if (ent.isFile() && /\.(?:[cm]?[jt]sx?|css|vue)$/.test(file)) yield file;
  }
}

// 只检查参与选择、分派、默认值的字面量，不把迁移映射、文案、注释都当成分支。
function styleDecisions(code: string, ids: readonly string[]): string[] {
  const source = ts.createSourceFile("theme.ts", code, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) {
      const p = node.parent;
      const selector = ts.isBinaryExpression(p) || ts.isCaseClause(p) ||
        ts.isConditionalExpression(p) || ts.isCallExpression(p) || ts.isParameter(p);
      if (selector && (ids.includes(node.text) || /^(?:fluent|md3|mica|immersive|fluent-dual-ring|md3-outline)$/.test(node.text))) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        hits.push(`${line + 1} ${node.getText()}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

const themeSelector = /\[\s*data-(?:surface-material|control-chrome|surface-style|theme-id)\s*[*^$~|]?=/i;

test("主题边界自检：改变量名或把主题选择器搬到公共 CSS 仍须拦截", () => {
  assert.equal(styleDecisions(`const compact = pack.id === 'sample';`, ["sample"]).length, 1);
  assert.equal(styleDecisions(`switch (mode) { case 'mica': break; }`, []).length, 1);
  assert.deepEqual(styleDecisions(`// 'mica'\nconst map = { old: 'sample' }; const height = size === 'sm' ? 1 : 2;`, ["sample"]), []);
  assert.ok(themeSelector.test(`html[data-control-chrome = 'fluent'] .ui-btn {}`));
  assert.ok(!themeSelector.test(`[data-theme-variant="dark"] [data-ui="button"] {}`));
});

test("已迁移的基础组件都不依赖旧设计前缀或具体业务页类名", () => {
  const issues: string[] = [];
  for (const name of slice) {
    const source = fs.readFileSync(`src/components/ui/${name}.vue`, "utf8");
    if (legacyNaming.test(source)) issues.push(`${name} 仍使用旧设计前缀`);
    if (/["'`](?:reader-|token-split-|model-switch-)[\w-]+/.test(source)) issues.push(`${name} 仍直接引用业务页样式`);
  }
  checkFindings(issues);
});

test("已迁移的组件样式不能按主题或旧材质分派，不能从旧词汇读取系统值", () => {
  const issues: string[] = [];
  for (const file of sources("src/styles")) {
    const css = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/\.(?:ui-(?:btn|card|segmented|selectable|text-trigger|dialog|confirm|menu|progress|spinner|loading-shape|inline-spinner|search-input|switch)|app-select)\b/.test(selector)) continue;
      if (themeSelector.test(selector)) issues.push(`${file}: ${selector.trim()}`);
      if (legacyNaming.test(declarations)) {
        issues.push(`${file}: ${selector.trim()} 引用旧令牌`);
      }
    }
  }
  checkFindings(issues);
});

test("全站退出条件：主题选择不能由宿主的风格分支或专属样式表决定", () => {
  const issues: string[] = [];
  for (const file of [...sources("shared"), ...sources("src"), ...sources("core")]) {
    const source = fs.readFileSync(file, "utf8");
    if (file.endsWith(".css") || file.endsWith(".vue")) {
      const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
      if (themeSelector.test(css)) issues.push(`${file} 按主题或风格枚举选择宿主样式`);
      if (file.endsWith(".css") && ["fluent2", ...stylePacks].includes(path.basename(file, ".css"))) {
        issues.push(`${file} 是宿主内的专属样式表`);
      }
    }
    if (!file.endsWith(".css") && (/fluent|md3|mica|immersive/.test(source) || stylePacks.some(id => source.includes(id)))) {
      let code = source;
      if (file.endsWith(".vue")) {
        const { descriptor } = parse(source, { filename: file });
        code = [descriptor.script?.content, descriptor.scriptSetup?.content].join("\n");
      }
      const hits = styleDecisions(code, stylePacks);
      if (hits.length) issues.push(`${file}:${hits[0]} 等 ${hits.length} 处`);
    }
  }
  checkFindings(issues);
});

test("全站退出条件：宿主不使用旧设计前缀", () => {
  const issues: string[] = [];
  for (const dir of ["shared", "core", "src", "server", "desktop", "cli"]) {
    for (const file of sources(dir)) {
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      const first = lines.findIndex(line => legacyNaming.test(line));
      if (first >= 0) issues.push(`${file}:${first + 1}`);
    }
  }
  checkFindings(issues);
});
