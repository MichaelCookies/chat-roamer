import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { builtinHost } from "../core/plugin-host";
import { DEFAULT_PLUGIN_ICON } from "../core/plugin-manifest";
import {
  DEFAULT_TYPOGRAPHY_TOKENS,
  FLUENT2_TYPOGRAPHY_TOKENS,
  builtinThemes,
  compileThemeCss,
} from "../shared/theme";

const ROOT = process.cwd();

function listFiles(dir: string, ext: string): string[] {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return [];
  const results: string[] = [];
  const stack = [full];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(entryPath);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        results.push(entryPath);
      }
    }
  }
  return results;
}

function readStripCssComments(filePath: string): string {
  return fs.readFileSync(filePath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractTemplate(vueSource: string): string {
  const start = vueSource.indexOf("<template>");
  const end = vueSource.lastIndexOf("</template>");
  if (start < 0 || end <= start) return "";
  return vueSource
    .slice(start + "<template>".length, end)
    .replace(/<!--[\s\S]*?-->/g, "");
}

function extractBalancedBlock(text: string, openBraceIndex: number): { body: string; endIndex: number } {
  let depth = 0;
  for (let i = openBraceIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return { body: text.slice(openBraceIndex + 1, i), endIndex: i };
      }
    }
  }
  throw new Error(`Unclosed brace starting at offset ${openBraceIndex}`);
}

const BANNED_UI_PATTERN =
  /·|停笔|收信|信箱|邮箱|投递上下文|加入信箱|寻址方式|唤醒链上限|下轮发话捎带|CLI 后台续跑|链路 0 \/ 3|能力查询 API|复制收件口令|静态 3 件套|默认英文目录|引用来源 \(Citations\)|信箱参数已隐藏/;

test("UI 模板文案不含中间点与淘汰后端术语", () => {
  const vueFiles = [
    path.join(ROOT, "src/App.vue"),
    ...listFiles("src/components", ".vue"),
    ...listFiles("src/pages", ".vue"),
  ];
  assert.ok(vueFiles.length > 0);
  for (const file of vueFiles) {
    const template = extractTemplate(fs.readFileSync(file, "utf8"));
    const match = template.match(BANNED_UI_PATTERN);
    assert.equal(
      match,
      null,
      `${path.relative(ROOT, file)} 出现禁用文案：${match?.[0] ?? ""}`,
    );
  }
  const formatSrc = fs.readFileSync(path.join(ROOT, "src/lib/format.ts"), "utf8");
  assert.ok(!formatSrc.includes("·"), "src/lib/format.ts 不得包含违禁中间点 ·");
  const gatewaySrc = fs.readFileSync(path.join(ROOT, "server/mcp-gateway.ts"), "utf8");
  assert.ok(!gatewaySrc.includes("信箱参数已隐藏"), "server/mcp-gateway.ts 不得包含后端黑话：信箱参数已隐藏");
});

test("UI 模板不使用裸复选框排阵与已淘汰胶囊 select", () => {
  const vueFiles = [...listFiles("src/components", ".vue"), ...listFiles("src/pages", ".vue")];
  for (const file of vueFiles) {
    const template = extractTemplate(fs.readFileSync(file, "utf8"));
    assert.ok(
      !template.includes("md3e-select--pill"),
      `${path.relative(ROOT, file)} 仍使用已淘汰的 md3e-select--pill`,
    );
    assert.ok(
      !/<select\b/i.test(template),
      `${path.relative(ROOT, file)} 禁止使用原生 <select> 下拉框（请使用 AppSelectMenu）`,
    );
    const inputs = template.match(/<input\b[^>]*>/gi) ?? [];
    for (const tag of inputs) {
      if (!/type\s*=\s*["']checkbox["']/i.test(tag)) continue;
      assert.ok(
        /md3e-switch-input|md3e-checkbox-input|filter-cli-checkbox-input/.test(tag),
        `${path.relative(ROOT, file)} 发现未经封装的原生 checkbox：${tag}`,
      );
    }
    assert.ok(
      !/v-for\s*=\s*["'][^"']*["'][\s\S]{0,180}?md3e-checkbox-input/.test(template),
      `${path.relative(ROOT, file)} 禁止使用 md3e-checkbox-input 构成复选框列表排阵（卡片与列表多选请使用 .md3e-selectable）`,
    );
  }
});

test("样式表按钮与徽章保持对称内边距与零单边 1px 补偿", () => {
  const cssFiles = listFiles("src/styles", ".css");
  assert.ok(cssFiles.length > 0);
  for (const file of cssFiles) {
    const css = readStripCssComments(file);
    const badPadding = css.match(/padding\s*:\s*0\s+\d+px\s+1px\b/i);
    assert.equal(
      badPadding,
      null,
      `${path.relative(ROOT, file)} 存在非对称 1px 内边距补偿：${badPadding?.[0] ?? ""}`,
    );
  }

  for (const stack of [
    DEFAULT_TYPOGRAPHY_TOKENS.sans,
    FLUENT2_TYPOGRAPHY_TOKENS.sans,
    FLUENT2_TYPOGRAPHY_TOKENS.display,
  ]) {
    const yaheiIdx = stack.indexOf("Microsoft YaHei UI");
    const segoeIdx = stack.indexOf("Segoe UI");
    assert.ok(yaheiIdx >= 0, `UI 字体栈须包含 Microsoft YaHei UI：${stack}`);
    if (segoeIdx >= 0) {
      assert.ok(
        yaheiIdx < segoeIdx,
        `UI 字体栈须将 Microsoft YaHei UI 置于西文 Segoe UI 之前，避免西文支柱拉低中文水平中轴线：${stack}`,
      );
    }
  }

  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  for (const selector of [
    ".md3e-btn {",
    ".md3e-btn--sm {",
    ".md3e-chip {",
    ".md3e-checkbox {",
    ".md3e-radio-row {",
  ]) {
    const idx = componentsCss.indexOf(selector);
    assert.ok(idx >= 0, `components.css 缺少 ${selector}`);
    const { body } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", idx));
    assert.ok(/line-height\s*:\s*1\b/.test(body), `${selector} 须声明 line-height: 1 保持水平中轴线居中`);
  }

  const dialogsCss = readStripCssComments(path.join(ROOT, "src/styles/dialogs.css"));
  const triggerIdx = dialogsCss.indexOf(".reader-text-trigger {");
  assert.ok(triggerIdx >= 0, "dialogs.css 缺少 .reader-text-trigger");
  const { body: triggerBody } = extractBalancedBlock(dialogsCss, dialogsCss.indexOf("{", triggerIdx));
  assert.ok(/line-height\s*:\s*1\b/.test(triggerBody), ".reader-text-trigger 须声明 line-height: 1 保持水平中轴线居中");
});

test("动画关键帧须位于顶层（@layer 外）、不耦合定位偏移且带 both 填充", () => {
  const cssFiles = listFiles("src/styles", ".css");
  for (const file of cssFiles) {
    const css = readStripCssComments(file);
    let depth = 0;
    for (let i = 0; i < css.length; i++) {
      const ch = css[i];
      if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
      } else if (ch === "@" && css.startsWith("@keyframes", i)) {
        assert.equal(
          depth,
          0,
          `${path.relative(ROOT, file)} 的 @keyframes 不得嵌套在 @layer/@media 内部`,
        );
        const openBrace = css.indexOf("{", i);
        assert.ok(openBrace > i);
        const { body, endIndex } = extractBalancedBlock(css, openBrace);
        assert.ok(
          !/translateX?\(\s*-50%/i.test(body),
          `${path.relative(ROOT, file)} 的 @keyframes 不得包含 translateX(-50%) 居中偏移`,
        );
        i = endIndex;
      }
    }
  }

  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  for (const selector of [
    ".md3e-menu-surface",
    ".md3e-menu-surface.is-up",
    ".md3e-menu-surface.is-contained",
  ]) {
    const idx = componentsCss.indexOf(`${selector} {`);
    assert.ok(idx >= 0, `缺少 ${selector} 样式块`);
    const { body } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", idx));
    const animMatch = body.match(/animation\s*:[^;]+;/);
    assert.ok(animMatch, `${selector} 缺少 animation 声明`);
    assert.ok(/\bboth\b/.test(animMatch[0]), `${selector} 的 animation 须包含 both 填充模式`);
  }
});

test("禁用普通组件点按圆角塌缩、过冲曲线、hover 上浮位移并适配 reduced-motion", () => {
  const cssFiles = listFiles("src/styles", ".css");
  for (const file of cssFiles) {
    const css = readStripCssComments(file);

    // 1. 禁止普通按钮、标签与卡片在 :active 时改变 border-radius
    for (const selRe of [
      /\.md3e-btn:active[^{]*\{/g,
      /\.md3e-chip:active[^{]*\{/g,
      /\.md3e-card--interactive:active[^{]*\{/g,
    ]) {
      for (const m of css.matchAll(selRe)) {
        const braceIdx = css.indexOf("{", m.index!);
        const { body } = extractBalancedBlock(css, braceIdx);
        assert.ok(
          !/border-radius\s*:/.test(body),
          `${path.relative(ROOT, file)} 禁止 ${m[0].slice(0, -1)} 修改 border-radius`,
        );
      }
    }

    // 2. 禁止 y1 > 1 或 y2 > 1 的过冲弹跳 cubic-bezier
    const beziers = css.matchAll(/cubic-bezier\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^)]+)\)/g);
    for (const m of beziers) {
      const y1 = Number(m[2]);
      const y2 = Number(m[4]);
      assert.ok(
        Number.isFinite(y1) && Number.isFinite(y2) && y1 >= 0 && y1 <= 1 && y2 >= 0 && y2 <= 1,
        `${path.relative(ROOT, file)} 禁止过冲或负向回弹曲线：${m[0]}`,
      );
    }

    // 3. 禁止 :hover 触发垂直上浮位移 translateY(-...)
    for (const m of css.matchAll(/([^{};]*:hover[^{};]*)\{/g)) {
      const braceIdx = css.indexOf("{", m.index!);
      const { body } = extractBalancedBlock(css, braceIdx);
      assert.ok(
        !/translateY\(\s*-/.test(body),
        `${path.relative(ROOT, file)} 禁止 ${m[1].trim()} 使用向上悬停位移`,
      );
    }
  }

  // 4. reduced-motion 覆盖弹窗、浮层、折叠面板、页面转场与加载动画
  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  const rmIdx = componentsCss.indexOf("@media (prefers-reduced-motion: reduce)");
  assert.ok(rmIdx >= 0, "components.css 缺少 prefers-reduced-motion 适配");
  const { body: rmBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", rmIdx));
  for (const requiredSelector of [
    ".md3e-dialog",
    ".md3e-menu-surface",
    ".md3e-collapse",
    ".md3e-popover-enter-active",
    ".md3e-page-enter-active",
    ".md3e-loading-shape",
    ".md3e-spinner",
    ".md3e-inline-spinner",
  ]) {
    assert.ok(rmBody.includes(requiredSelector), `prefers-reduced-motion 缺少 ${requiredSelector}`);
  }
  assert.ok(/animation\s*:\s*none/.test(rmBody));
  assert.ok(/transition-duration\s*:/.test(rmBody));
});

test("全链路动效原语完备性：弹窗 @starting-style、平滑折叠、零等待路由转场与统一动效入口", () => {
  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  assert.ok(componentsCss.includes("@starting-style"), "components.css 缺少弹窗 @starting-style 入场过渡");
  assert.ok(componentsCss.includes("allow-discrete"), "components.css 缺少弹窗 allow-discrete 退场过渡");
  assert.ok(componentsCss.includes(".md3e-collapse"), "components.css 缺少 .md3e-collapse 平滑折叠原语");
  assert.ok(componentsCss.includes(".md3e-collapse.is-instant"), "components.css 缺少超长折叠降级开关 .is-instant");
  assert.ok(componentsCss.includes(".md3e-page-enter-active"), "components.css 缺少 .md3e-page-enter-active 路由转场");
  assert.ok(!componentsCss.includes(".md3e-page-leave-active"), "路由转场须零等待，不得包含 .md3e-page-leave-active");

  const appearanceVue = fs.readFileSync(
    path.join(ROOT, "src/components/AppearanceDialog.vue"),
    "utf8",
  );
  assert.ok(!appearanceVue.includes("Expressive 弹性"), "AppearanceDialog 不应再保留已淘汰的动效方案开关");
  assert.ok(!appearanceVue.includes("交互动效方案"), "AppearanceDialog 不应再展示冗余动效方案分组");

  // 分体按钮类名完整性守卫，防止模板重组时写入旧死类名
  const vueFiles = [
    path.join(ROOT, "src/App.vue"),
    ...listFiles("src/components", ".vue"),
    ...listFiles("src/pages", ".vue"),
  ];
  for (const file of vueFiles) {
    const template = extractTemplate(fs.readFileSync(file, "utf8"));
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    for (const deadCls of ["md3e-split-btn", "md3e-split-lead", "md3e-split-trail"]) {
      assert.ok(
        !new RegExp(`\\b${deadCls}\\b`).test(template),
        `${rel} 不得使用已废弃的分体按钮类名 ${deadCls}`,
      );
    }
    if (template.includes("md3e-split-wrap")) {
      assert.ok(
        template.includes("md3e-split-leading") && template.includes("md3e-split-trailing"),
        `${rel} 使用 md3e-split-wrap 时必须同时包含 md3e-split-leading 与 md3e-split-trailing`,
      );
    }
  }

  // 动效零过冲与零重排守卫：主题无 >1 linear() 过冲，开关/进度条不动画 width/height/flex-basis，步进器不用等宽字体
  for (const theme of builtinThemes) {
    const compiled = compileThemeCss(theme);
    const linearCalls = compiled.match(/linear\([^)]*\)/g) ?? [];
    for (const expr of linearCalls) {
      const nums = expr.match(/\b1\.\d+\b/g) ?? [];
      for (const n of nums) {
        assert.ok(Number(n) <= 1, `主题 ${theme.id} 包含 >1 过冲弹簧关键点：${n}`);
      }
    }
  }

  const switchAfterIdx = componentsCss.indexOf(".md3e-switch-input::after {");
  assert.ok(switchAfterIdx >= 0);
  const { body: switchAfterBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", switchAfterIdx));
  assert.ok(
    !/transition\s*:[^;]*(?:\bwidth\b|\bheight\b)/i.test(switchAfterBody),
    ".md3e-switch-input::after 不得直接过渡 width/height（请使用 GPU transform: scale）",
  );

  const progressFillIdx = componentsCss.indexOf(".md3e-progress-fill {");
  assert.ok(progressFillIdx >= 0);
  const { body: progressFillBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", progressFillIdx));
  assert.ok(!/flex-basis/i.test(progressFillBody), ".md3e-progress-fill 不得过渡布局属性 flex-basis");

  const overviewCss = readStripCssComments(path.join(ROOT, "src/styles/overview.css"));
  const tokenSegIdx = overviewCss.indexOf(".token-split-seg {");
  assert.ok(tokenSegIdx >= 0);
  const { body: tokenSegBody } = extractBalancedBlock(overviewCss, overviewCss.indexOf("{", tokenSegIdx));
  assert.ok(!/transition\s*:[^;]*\bwidth\b/i.test(tokenSegBody), ".token-split-seg 不得过渡布局属性 width");

  const stepperValIdx = componentsCss.indexOf(".md3e-stepper-val {");
  assert.ok(stepperValIdx >= 0);
  const { body: stepperValBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", stepperValIdx));
  assert.ok(!/--m3-font-mono/.test(stepperValBody), ".md3e-stepper-val 不得强套等宽字体以防中文混排基线错位");

  for (const selector of [".md3e-seg-pending {", ".md3e-seg-composer {"]) {
    const idx = componentsCss.indexOf(selector);
    assert.ok(idx >= 0);
    const { body } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", idx));
    assert.ok(!/\bease\s*;/.test(body), `${selector} 不得使用裸 ease 曲线`);
  }
  const layoutCssMotion = readStripCssComments(path.join(ROOT, "src/styles/layout.css"));
  const headerTipIdx = layoutCssMotion.indexOf(".header-tooltip {");
  assert.ok(headerTipIdx >= 0);
  const { body: headerTipBody } = extractBalancedBlock(layoutCssMotion, layoutCssMotion.indexOf("{", headerTipIdx));
  assert.ok(!/\bease\b/.test(headerTipBody), ".header-tooltip 不得使用裸 ease 曲线");

  const chatCssMotion = readStripCssComments(path.join(ROOT, "src/styles/chat.css"));
  const dockTipIdx = chatCssMotion.indexOf(".reader-toolbar-tooltip {");
  assert.ok(dockTipIdx >= 0);
  const { body: dockTipBody } = extractBalancedBlock(chatCssMotion, chatCssMotion.indexOf("{", dockTipIdx));
  assert.ok(!/\bease\b/.test(dockTipBody), ".reader-toolbar-tooltip 不得使用裸 ease 曲线");
});

test("Markdown 表格容器保持标准 table 布局（禁止 display: block 破坏列宽）", () => {
  const proseCss = readStripCssComments(path.join(ROOT, "src/styles/prose.css"));
  const tableIdx = proseCss.indexOf(".article-prose table {");
  assert.ok(tableIdx >= 0, "prose.css 缺少 .article-prose table 样式块");
  const { body } = extractBalancedBlock(proseCss, proseCss.indexOf("{", tableIdx));
  assert.ok(!/display\s*:\s*block\b/i.test(body), ".article-prose table 不得使用 display: block");
  assert.ok(proseCss.includes(".article-prose .md-table-wrap"), "prose.css 缺少 .md-table-wrap 滚动容器");
});

test("交互遮罩伪元素须继承圆角，且组件样式表无重复或废弃原语", () => {
  const cssFiles = listFiles("src/styles", ".css");
  for (const file of cssFiles) {
    const css = readStripCssComments(file);
    for (const m of css.matchAll(/([^{};]*::(?:before|after)[^{};]*)\{/g)) {
      const braceIdx = css.indexOf("{", m.index!);
      const { body } = extractBalancedBlock(css, braceIdx);
      if (/position\s*:\s*absolute\b/i.test(body) && /inset\s*:\s*0\b/i.test(body)) {
        assert.ok(
          /border-radius\s*:\s*inherit\b/i.test(body),
          `${path.relative(ROOT, file)} 的 ${m[1].trim()} 使用了 inset: 0 遮罩但缺少 border-radius: inherit`,
        );
      }
    }
  }

  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  const menuItemDefs = [...componentsCss.matchAll(/\.md3e-menu-item\s*\{/g)];
  assert.equal(menuItemDefs.length, 1, "components.css 中的 .md3e-menu-item 定义必须唯一");
  assert.ok(!/\.md3e-menu\s*\{/.test(componentsCss), "components.css 不得保留已淘汰的 .md3e-menu");
  assert.ok(!componentsCss.includes(".md3e-select--pill"), "components.css 不得保留已淘汰的 .md3e-select--pill");

  const spinnerIdx = componentsCss.indexOf(".md3e-spinner {");
  assert.ok(spinnerIdx >= 0, "components.css 缺少 .md3e-spinner 样式块");
  const { body: spinnerBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", spinnerIdx));
  assert.ok(!/background-color\s*:/i.test(spinnerBody), ".md3e-spinner 默认无容器模式不应自带圆形 background-color");
  assert.ok(!/border-radius\s*:\s*50%/i.test(spinnerBody), ".md3e-spinner 默认无容器模式不应自带 border-radius: 50%");
});

test("浮层菜单表面须自适应内容宽度、裁剪溢出且模板禁止写死固定宽度", () => {
  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  const surfaceIdx = componentsCss.indexOf(".md3e-menu-surface {");
  assert.ok(surfaceIdx >= 0, "components.css 缺少 .md3e-menu-surface 样式块");
  const { body: surfaceBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", surfaceIdx));
  assert.ok(/width\s*:\s*max-content\b/i.test(surfaceBody), ".md3e-menu-surface 须声明 width: max-content");
  assert.ok(/overflow\s*:\s*hidden\b/i.test(surfaceBody), ".md3e-menu-surface 须声明 overflow: hidden");

  const layoutCss = readStripCssComments(path.join(ROOT, "src/styles/layout.css"));
  for (const selector of [".source-dropdown-menu {", ".app-select-menu {"]) {
    const idx = layoutCss.indexOf(selector);
    assert.ok(idx >= 0, `layout.css 缺少 ${selector}`);
    const { body } = extractBalancedBlock(layoutCss, layoutCss.indexOf("{", idx));
    assert.ok(/width\s*:\s*max-content\b/i.test(body), `${selector} 须声明 width: max-content`);
    assert.ok(/overflow\s*:\s*hidden\b/i.test(body), `${selector} 须声明 overflow: hidden`);
  }

  const vueFiles = [...listFiles("src/components", ".vue"), ...listFiles("src/pages", ".vue")];
  for (const file of vueFiles) {
    const template = extractTemplate(fs.readFileSync(file, "utf8"));
    for (const tag of template.match(/<div\b[^>]*md3e-menu-surface[^>]*>/gi) ?? []) {
      const styleMatch = tag.match(/style\s*=\s*"([^"]*)"/i);
      if (styleMatch) {
        assert.ok(
          !/(?:^|[;\s])width\s*:\s*\d+px/i.test(styleMatch[1]),
          `${path.relative(ROOT, file)} 的浮层菜单不得写死固定 width:px（请使用 min-width）：${styleMatch[1]}`,
        );
      }
    }
  }
});

test("桌面固定工作区与零套娃滚动守卫：禁止整页灰槽、网页底栏及工具日志与追问外框内层滚动条", () => {
  const baseCss = readStripCssComments(path.join(ROOT, "src/styles/base.css"));
  assert.ok(!/scrollbar-gutter\s*:\s*stable/i.test(baseCss), "base.css 不得开启整页常驻 scrollbar-gutter: stable");
  assert.ok(/scrollbar-width\s*:\s*none/i.test(baseCss), "base.css 须隐藏原生浏览器灰轨滚动条");

  for (const cssFile of listFiles("src/styles", ".css")) {
    const cssText = readStripCssComments(cssFile);
    assert.ok(
      !/scrollbar-width\s*:\s*(?:thin|auto)\b/i.test(cssText),
      `${path.relative(ROOT, cssFile)} 不得局部恢复 scrollbar-width: thin/auto，以免出现原生与悬浮双滑块重叠`,
    );
  }

  const appVue = fs.readFileSync(path.join(ROOT, "src/App.vue"), "utf8");
  assert.ok(!/<footer\b[^>]*app-footer/i.test(appVue), "App.vue 不得保留网页式底部版权栏");
  assert.ok(appVue.includes("OverlayScrollThumb"), "App.vue 须挂载全局自动隐藏悬浮滑块");

  const layoutCss = readStripCssComments(path.join(ROOT, "src/styles/layout.css"));
  const shellIdx = layoutCss.indexOf(".app-shell {");
  assert.ok(shellIdx >= 0);
  const { body: shellBody } = extractBalancedBlock(layoutCss, layoutCss.indexOf("{", shellIdx));
  assert.ok(/height\s*:\s*100dvh\b/i.test(shellBody), ".app-shell 须固定 100dvh 桌面工作区高度");
  assert.ok(/overflow\s*:\s*hidden\b/i.test(shellBody), ".app-shell 外层须锁定 overflow: hidden");

  const logIdx = layoutCss.indexOf(".mcp-call-log {");
  assert.ok(logIdx >= 0);
  const { body: logBody } = extractBalancedBlock(layoutCss, layoutCss.indexOf("{", logIdx));
  assert.ok(!/overflow(?:-y)?\s*:\s*auto\b/i.test(logBody), ".mcp-call-log 不得嵌套内层纵向滚动条");

  const chatCss = readStripCssComments(path.join(ROOT, "src/styles/chat.css"));
  for (const selector of [".tool-step-pre {", ".reader-composer-popover {"]) {
    const idx = chatCss.indexOf(selector);
    assert.ok(idx >= 0, `chat.css 缺少 ${selector}`);
    const { body } = extractBalancedBlock(chatCss, chatCss.indexOf("{", idx));
    assert.ok(!/overflow(?:-y)?\s*:\s*auto\b/i.test(body), `${selector} 不得嵌套纵向滚动条`);
  }
});

test("总览页受控 KeepAlive 保活、停用态路由守卫与按帧渐进挂载守卫", () => {
  const appVue = fs.readFileSync(path.join(ROOT, "src/App.vue"), "utf8");
  assert.ok(
    /<KeepAlive\b[^>]*include="SourceOverviewPage"/i.test(appVue),
    "App.vue 须使用受控 <KeepAlive include=\"SourceOverviewPage\"> 保活总览页",
  );

  const overviewVue = fs.readFileSync(
    path.join(ROOT, "src/pages/SourceOverviewPage.vue"),
    "utf8",
  );
  assert.ok(
    /defineOptions\(\{\s*name:\s*"SourceOverviewPage"/m.test(overviewVue),
    "SourceOverviewPage.vue 须显式声明组件名 SourceOverviewPage 以匹配 KeepAlive",
  );
  assert.ok(
    overviewVue.includes("onActivated") &&
      overviewVue.includes("onDeactivated") &&
      overviewVue.includes("if (!isPageActive.value) return;"),
    "SourceOverviewPage.vue 须在停用态冻结路由监听并在激活时恢复滚动与阅读进度",
  );
  const pageActiveDeclIdx = overviewVue.indexOf("const isPageActive =");
  const lastActiveDeclIdx = overviewVue.indexOf("const lastActiveSourceId =");
  const activeSourceDeclIdx = overviewVue.indexOf("const activeSourceId =");
  assert.ok(
    pageActiveDeclIdx >= 0 &&
      lastActiveDeclIdx >= 0 &&
      activeSourceDeclIdx >= 0 &&
      pageActiveDeclIdx < activeSourceDeclIdx &&
      lastActiveDeclIdx < activeSourceDeclIdx,
    "SourceOverviewPage.vue 中 isPageActive / lastActiveSourceId 须在 activeSourceId 之前声明以防止初始化白屏",
  );
  assert.ok(
    overviewVue.includes("requestAnimationFrame") &&
      overviewVue.includes("v-for=\"item in visibleCards\""),
    "SourceOverviewPage.vue 须通过 requestAnimationFrame 按帧分批挂载会话卡片",
  );

  const markdownTs = fs.readFileSync(
    path.join(ROOT, "src/lib/markdown.ts"),
    "utf8",
  );
  assert.ok(
    markdownTs.includes("MAX_HIGHLIGHT_CODE_CHARS"),
    "markdown.ts 须限制超长单代码块同步语法高亮上限以防止切页掉帧",
  );
});

test("去胶囊化与 MD3E 连接按钮组原语守卫", () => {
  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  const groupIdx = componentsCss.indexOf(".md3e-connected-group {");
  assert.ok(groupIdx >= 0, "components.css 缺少 .md3e-connected-group 样式块");
  const { body: groupBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", groupIdx));
  assert.ok(/gap\s*:\s*2px\b/i.test(groupBody), ".md3e-connected-group 须使用 2px 细缝");

  const activeIdx = componentsCss.indexOf(".md3e-connected-item.is-active {");
  assert.ok(activeIdx >= 0, "components.css 缺少 .md3e-connected-item.is-active 样式块");
  const { body: activeBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", activeIdx));
  assert.ok(
    /border-radius\s*:\s*var\(--ui-segmented-item-radius\)/i.test(activeBody),
    ".md3e-connected-item.is-active 须使用有界契约半径 --ui-segmented-item-radius 实现平滑圆角形变",
  );
  assert.ok(
    !/var\(--m3-shape-full\)|9999px/i.test(activeBody),
    ".md3e-connected-item.is-active 不得使用 9999px/--m3-shape-full 以免浏览器跳过圆角插值动画",
  );
  assert.ok(
    componentsCss.includes(".md3e-tab-panel-enter-active"),
    "components.css 缺少 .md3e-tab-panel-enter-active Tab 内容过渡",
  );
  assert.ok(
    componentsCss.includes(".md3e-connected-item,\n") || componentsCss.includes(".md3e-connected-item,"),
    "prefers-reduced-motion 须覆盖 .md3e-connected-item",
  );

  const layoutCss = readStripCssComments(path.join(ROOT, "src/styles/layout.css"));
  const switcherIdx = layoutCss.indexOf(".source-switcher-trigger {");
  assert.ok(switcherIdx >= 0, "layout.css 缺少 .source-switcher-trigger");
  const { body: switcherBody } = extractBalancedBlock(layoutCss, layoutCss.indexOf("{", switcherIdx));
  assert.ok(
    !/var\(--m3-secondary-container\)/.test(switcherBody),
    "顶栏 .source-switcher-trigger 不得使用蓝色胶囊底纹",
  );

  for (const fullPath of [
    path.join(ROOT, "src/components/SourcePluginsDialog.vue"),
    ...listFiles("src/components/plugins", ".vue"),
  ]) {
    const pluginsSrc = fs.readFileSync(fullPath, "utf8");
    const relPath = path.relative(ROOT, fullPath).replace(/\\/g, "/");
    assert.ok(
      !pluginsSrc.includes("md3e-btn--outlined"),
      `${relPath} 不得使用带边框胶囊按钮 md3e-btn--outlined`,
    );
  }

  for (const relPath of [
    "src/components/SearchDialog.vue",
    "src/components/overview/ConversationBreakdownCard.vue",
    "src/components/ReferencePickerDialog.vue",
    "src/components/collab/CollabPartnerPicker.vue",
    "src/components/CreateConversationDialog.vue",
    "src/components/QueueDialog.vue",
    "src/components/SourcePluginsDialog.vue",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    assert.ok(
      src.includes("md3e-connected-group") || src.includes("UiSegmented"),
      `${relPath} 必须使用 UiSegmented / .md3e-connected-group`,
    );
  }

  for (const relPath of [
    "src/components/QueueDialog.vue",
    "src/components/reader/ReaderComposerPopover.vue",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    assert.ok(src.includes("PendingMailCard"), `${relPath} 必须复用共享组件 PendingMailCard`);
  }

  const btnIdx = componentsCss.indexOf(".md3e-btn {");
  assert.ok(btnIdx >= 0, "components.css 缺少 .md3e-btn");
  const { body: btnBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", btnIdx));
  assert.ok(
    /flex-shrink\s*:\s*0\b/i.test(btnBody),
    "components.css 中 .md3e-btn 须设置 flex-shrink: 0 防止 Flex 压缩裁剪按钮文字",
  );

  const mcpConsoleSrc = fs.readFileSync(path.join(ROOT, "src/components/McpConsoleDialog.vue"), "utf8");
  const mcpConnectSrc = fs.readFileSync(
    path.join(ROOT, "src/components/McpClientConnectSection.vue"),
    "utf8",
  );
  const mcpCombinedSrc = `${mcpConsoleSrc}\n${mcpConnectSrc}`;
  assert.ok(
    !mcpCombinedSrc.includes("md3e-btn--outlined") &&
      !mcpCombinedSrc.includes("md3e-btn--filled") &&
      !mcpCombinedSrc.includes("md3e-btn--tonal"),
    "McpConsoleDialog.vue / McpClientConnectSection.vue 不得使用带边框/填充胶囊按钮，须使用无边框文字触发器",
  );
  assert.ok(
    mcpConnectSrc.includes('tone="primary"') &&
      mcpConnectSrc.includes("一键连接") &&
      mcpConnectSrc.includes('tone="danger"') &&
      mcpConnectSrc.includes("断开连接") &&
      mcpConnectSrc.includes("<UiFlyout"),
    "McpClientConnectSection.vue 未连接行须使用主题色「一键连接」，已连接行须将「重新同步配置」与红色「断开连接」收进末尾 ⋯ 浮层菜单以保持混排右缘对齐",
  );
  assert.ok(
    !mcpCombinedSrc.includes("assistant-status-slot"),
    "McpConsoleDialog.vue / McpClientConnectSection.vue 不得在操作按钮前叠加冗余状态槽 assistant-status-slot",
  );

  const pluginCardSrc = fs.readFileSync(
    path.join(ROOT, "src/components/plugins/PluginPackageCard.vue"),
    "utf8",
  );
  assert.ok(
    pluginCardSrc.includes("plugin-path-input-wrap") && pluginCardSrc.includes("isDirDirty"),
    "PluginPackageCard.vue 须内嵌文件夹选择器并仅在路径修改后显示「应用目录」文字动作",
  );

  const overviewCardSrc = fs.readFileSync(
    path.join(ROOT, "src/components/overview/OverviewConversationCard.vue"),
    "utf8",
  );
  assert.ok(
    !overviewCardSrc.includes("token-split-bar") && !overviewCardSrc.includes("formatSize("),
    "OverviewConversationCard.vue 须保持三层克制阅读流，不得堆叠三色进度条或磁盘文件大小",
  );

  const overviewPageSrc = fs.readFileSync(path.join(ROOT, "src/pages/SourceOverviewPage.vue"), "utf8");
  assert.ok(
    overviewPageSrc.includes("按时间排序") && !overviewPageSrc.includes("按收藏与时间"),
    "SourceOverviewPage.vue 排序须解绑收藏并使用按时间排序",
  );

  const readerDock = fs.readFileSync(path.join(ROOT, "src/components/reader/ReaderFloatingDock.vue"), "utf8");
  assert.ok(
    readerDock.includes("继续提问") && !readerDock.includes("<span>追问</span>"),
    "ReaderFloatingDock.vue 触发按钮文案须统一为「继续提问」",
  );

  const readerHeader = fs.readFileSync(path.join(ROOT, "src/components/reader/ReaderHeaderCard.vue"), "utf8");
  assert.ok(
    !readerHeader.includes("继续提问") && !readerHeader.includes("reader-composer-trigger"),
    "ReaderHeaderCard.vue 不得在顶部重复堆叠「继续提问」按钮（底部悬浮按钮已常驻提供该入口）",
  );
  const readerExportMenu = fs.readFileSync(path.join(ROOT, "src/components/reader/ReaderExportMenu.vue"), "utf8");
  assert.ok(
    readerHeader.includes("<ReaderExportMenu") &&
      readerHeader.includes("!readerExport.headerScrolledOut.value") &&
      readerExportMenu.includes('variant="ghost"') &&
      readerExportMenu.includes('tone="primary"') &&
      !readerHeader.includes("引用并新建对话"),
    "ReaderHeaderCard.vue 须挂载共享无边框主题色导出菜单（滚出头卡时自动移交顶栏），且顶部更多选项不得重复挂载「引用并新建对话」",
  );
  const readerPage = fs.readFileSync(path.join(ROOT, "src/pages/ReaderPage.vue"), "utf8");
  assert.ok(
    readerPage.includes("reader-float-pill-group") && !readerPage.includes("resume-reading-bar"),
    "ReaderPage.vue 须使用底部 .reader-float-pill-group 替代顶部 .resume-reading-bar",
  );
  const cwdPicker = fs.readFileSync(path.join(ROOT, "src/components/collab/WorkspaceCwdPicker.vue"), "utf8");
  assert.ok(
    cwdPicker.includes("folder-plus") && cwdPicker.includes("选择其他目录"),
    "WorkspaceCwdPicker.vue 须使用无边框「选择其他目录」文字动作",
  );

  const chatCss = readStripCssComments(path.join(ROOT, "src/styles/chat.css"));
  const fabIdx = chatCss.indexOf(".reader-floating-fab {");
  const fabActiveIdx = chatCss.indexOf(".reader-floating-fab.is-active {");
  assert.ok(fabIdx >= 0 && fabActiveIdx >= 0, "chat.css 缺少 .reader-floating-fab 及其展开态");
  const { body: fabBody } = extractBalancedBlock(chatCss, chatCss.indexOf("{", fabIdx));
  const { body: fabActiveBody } = extractBalancedBlock(chatCss, chatCss.indexOf("{", fabActiveIdx));
  assert.ok(/border-radius\s*:\s*25px\b/i.test(fabBody), ".reader-floating-fab 默认态须为 25px 胶囊圆角");
  assert.ok(/border-radius\s*:\s*16px\b/i.test(fabActiveBody), ".reader-floating-fab.is-active 须形变为 16px 圆角");
});

test("前后端核心模块（core / server / src）零硬编码具体数据源或助手 ID，且内置图标全部通过净化", () => {
  const hardcodedIdRe = /['"](?:aistudio|codex|claude|antigravity)['"]/;
  const targetFiles = [
    ...listFiles("core", ".ts"),
    ...listFiles("cli", ".ts"),
    ...listFiles("server", ".ts"),
    ...listFiles("src", ".ts"),
    ...listFiles("src", ".vue"),
  ];
  assert.ok(targetFiles.length > 0);
  for (const file of targetFiles) {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    for (const [idx, line] of lines.entries()) {
      const match = line.match(hardcodedIdRe);
      assert.equal(
        match,
        null,
        `${path.relative(ROOT, file)}:${idx + 1} 出现硬编码来源或助手 ID：${match?.[0] ?? ""}`,
      );
    }
  }

  const readerSrc = fs.readFileSync(path.join(ROOT, "src/pages/ReaderPage.vue"), "utf8");
  const readerHeaderSrc = fs.readFileSync(
    path.join(ROOT, "src/components/reader/ReaderHeaderCard.vue"),
    "utf8",
  );
  const readerExportSrc = fs.readFileSync(
    path.join(ROOT, "src/composables/useReaderExport.ts"),
    "utf8",
  );
  assert.ok(
    !readerSrc.includes("exportConversationToMarkdown") &&
      !readerHeaderSrc.includes("exportConversationToMarkdown") &&
      !readerExportSrc.includes("exportConversationToMarkdown"),
    "ReaderPage / ReaderHeaderCard / useReaderExport 不得硬编码调用 exportConversationToMarkdown，须通过动态导出插件执行",
  );
  assert.ok(
    readerHeaderSrc.includes("ReaderExportMenu") && readerExportSrc.includes("runExporterPlugin"),
    "阅读页导出须通过共享 ReaderExportMenu 与 useReaderExport 调用 runExporterPlugin 执行",
  );

  const builtinIds = builtinHost.listPlugins().filter((p) => p.origin === "builtin").map((p) => p.id);
  assert.equal(builtinIds.length, 5, `应发现 5 个内置单包插件，实际为：${builtinIds.join(", ")}`);
  for (const id of builtinIds) {
    const svg = builtinHost.getIcon(id);
    assert.ok(svg && svg !== DEFAULT_PLUGIN_ICON, `内置插件 ${id} 的 icon.svg 未通过安全净化或回退为了默认图标`);
  }
});

test("M4 模块体量守卫：前后端核心与前端源码单文件不超过 960 行", () => {
  const MAX_MODULE_LINES = 960;
  const targets = [
    ...listFiles("core", ".ts"),
    ...listFiles("cli", ".ts"),
    ...listFiles("server", ".ts"),
    ...listFiles("src", ".ts"),
    ...listFiles("src", ".vue"),
  ];
  const oversized: string[] = [];
  for (const fullPath of targets) {
    const lineCount = fs.readFileSync(fullPath, "utf8").split(/\r?\n/).length;
    if (lineCount > MAX_MODULE_LINES) {
      const rel = path.relative(ROOT, fullPath).replace(/\\/g, "/");
      oversized.push(`${rel} (${lineCount} 行)`);
    }
  }
  assert.deepEqual(oversized, [], `存在超过 ${MAX_MODULE_LINES} 行的单文件模块：\n${oversized.join("\n")}`);
});

test("v1.3.0 桌面大屏去网页味骨架守卫：一体化顶栏、总览轻筛选侧轨与 auto-fill 多列网格、阅读页常驻大纲与底部停靠追问栏", () => {
  const headerVue = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/AppHeader.vue"), "utf8"),
  );
  const sourceRailVue = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/AppSourceRail.vue"), "utf8"),
  );
  assert.ok(!headerVue.includes("brand-title-text"), "AppHeader.vue 左上角不得渲染品牌文字标题 brand-title-text");
  assert.ok(
    sourceRailVue.includes("brand-icon-only") && !headerVue.includes("brand-icon-only"),
    "纯图标品牌触发器 brand-icon-only 须唯一置于全高左轨 AppSourceRail.vue 顶端，不得在 AppHeader.vue 重复挂载",
  );
  assert.ok(
    sourceRailVue.includes('name="settings"') &&
      !sourceRailVue.includes('name="palette"') &&
      !headerVue.includes('name="settings"'),
    "全局「设置」入口须唯一收口于全高左轨底部齿轮按钮，严禁左轨调色盘与顶栏齿轮双图标重复指向同一弹窗",
  );
  assert.ok(headerVue.includes("header-overview-stats"), "AppHeader.vue 须融合总览统计入口 header-overview-stats");
  assert.ok(!headerVue.includes("header-path-capsule"), "AppHeader.vue 顶栏不得直接裸露底层磁盘路径胶囊 header-path-capsule");
  assert.ok(headerVue.includes("header-reader-title-btn"), "AppHeader.vue 须支持阅读页滚出头卡后浮现当前对话标题");

  const layoutCss = readStripCssComments(path.join(ROOT, "src/styles/layout.css"));
  assert.ok(layoutCss.includes("max-width: 1023px"), "layout.css 须包含 <1024px 隐藏顶栏统计与折叠搜索图标断点");
  const media1023Idx = layoutCss.indexOf("@media (max-width: 1023px)", layoutCss.indexOf(".header-search-pill"));
  assert.ok(media1023Idx >= 0, "layout.css 须在 .header-search-pill 后包含 @media (max-width: 1023px) 断点");
  const { body: media1023Body } = extractBalancedBlock(layoutCss, layoutCss.indexOf("{", media1023Idx));
  assert.ok(
    /\.header-search-pill\s*\{[^}]*background-color\s*:\s*transparent\b/i.test(media1023Body),
    "<1024px 搜索折叠为纯图标按钮时不得保留背景底盘（须为 background-color: transparent）",
  );
  const fluentCss = readStripCssComments(path.join(ROOT, "src/styles/fluent2.css"));
  const fluent1023Idx = fluentCss.indexOf("@media (max-width: 1023px)");
  assert.ok(fluent1023Idx >= 0, "fluent2.css 须包含 <1024px 搜索图标无底盘适配");
  const { body: fluent1023Body } = extractBalancedBlock(fluentCss, fluentCss.indexOf("{", fluent1023Idx));
  assert.ok(
    /background-color\s*:\s*transparent\b/i.test(fluent1023Body) && /box-shadow\s*:\s*none\b/i.test(fluent1023Body),
    "fluent2.css <1024px 搜索图标按钮不得保留白色底盘或阴影",
  );
  assert.ok(
    !layoutCss.includes("min-width: 130px"),
    "layout.css 不得残留旧版 @media (max-width: 960px) 搜索胶囊 min-width 撑宽规则",
  );

  assert.equal(
    fs.existsSync(path.join(ROOT, "src/components/overview/ArchiveHeroCard.vue")),
    false,
    "旧版横幅卡 ArchiveHeroCard.vue 应已移除并融合入顶栏与左侧轻筛选轨",
  );

  const overviewVue = fs.readFileSync(path.join(ROOT, "src/pages/SourceOverviewPage.vue"), "utf8");
  assert.ok(!overviewVue.includes("ArchiveHeroCard"), "SourceOverviewPage.vue 不得再挂载 ArchiveHeroCard");
  assert.ok(overviewVue.includes("OverviewFilterRail"), "SourceOverviewPage.vue 须挂载左侧轻筛选侧轨 OverviewFilterRail");

  const overviewCss = readStripCssComments(path.join(ROOT, "src/styles/overview.css"));
  const gridIdx = overviewCss.indexOf(".conversation-grid {");
  assert.ok(gridIdx >= 0, "overview.css 缺少 .conversation-grid");
  const { body: gridBody } = extractBalancedBlock(overviewCss, overviewCss.indexOf("{", gridIdx));
  assert.ok(/repeat\(\s*auto-fill\b/i.test(gridBody), ".conversation-grid 须使用 repeat(auto-fill, ...) 自适应多列网格");

  const readerVue = fs.readFileSync(path.join(ROOT, "src/pages/ReaderPage.vue"), "utf8");
  assert.ok(readerVue.includes("ReaderTurnOutline"), "ReaderPage.vue 须挂载大屏右侧常驻轮次大纲 ReaderTurnOutline");

  const chatCss = readStripCssComments(path.join(ROOT, "src/styles/chat.css"));
  const wrapIdx = chatCss.indexOf(".reader-floating-wrap {");
  assert.ok(wrapIdx >= 0, "chat.css 缺少 .reader-floating-wrap");
  const { body: wrapBody } = extractBalancedBlock(chatCss, chatCss.indexOf("{", wrapIdx));
  assert.ok(/position\s*:\s*sticky\b/i.test(wrapBody), ".reader-floating-wrap 须采用文档流 position: sticky 底部停靠推挤正文，不得 fixed 悬浮遮挡末行");

  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  assert.ok(
    componentsCss.includes(".md3e-connected-group:empty"),
    "components.css 须为 .md3e-connected-group:empty 声明 display: none 兜底防止空白分段槽",
  );
  const searchDialogVue = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/SearchDialog.vue"), "utf8"),
  );
  const searchGroupIdx =
    searchDialogVue.indexOf('class="md3e-connected-group"') >= 0
      ? searchDialogVue.indexOf('class="md3e-connected-group"')
      : searchDialogVue.indexOf("<UiSegmented");
  assert.ok(searchGroupIdx >= 0, "SearchDialog.vue 缺少 UiSegmented / .md3e-connected-group");
  const searchGroupTagSlice = searchDialogVue.slice(
    Math.max(0, searchGroupIdx - 4),
    searchGroupIdx + 120,
  );
  assert.ok(
    searchGroupTagSlice.includes('v-if="sources.enabledPlugins.value.length > 1"'),
    "SearchDialog.vue 来源分段筛选栏仅可在启用数据源 > 1 时渲染，禁止空骨架出现空槽",
  );

  const badgeMonoIdx = componentsCss.indexOf(".md3e-badge--mono {");
  assert.ok(badgeMonoIdx >= 0, "components.css 缺少 .md3e-badge--mono");
  const { body: badgeMonoBody } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", badgeMonoIdx));
  assert.ok(
    !badgeMonoBody.includes("--m3-font-mono") && badgeMonoBody.includes("tabular-nums"),
    ".md3e-badge--mono 须使用正文字体配合 tabular-nums，禁止套用终端等宽字体导致行内徽章下沉错位",
  );
  for (const sel of [".msg-time", ".chat-turn-role", ".chat-role-avatar", ".chat-turn-meta"]) {
    const idx = chatCss.indexOf(`${sel} {`);
    assert.ok(idx >= 0, `chat.css 缺少 ${sel}`);
    const { body } = extractBalancedBlock(chatCss, chatCss.indexOf("{", idx));
    assert.ok(/\bline-height\s*:\s*1\b/.test(body), `chat.css ${sel} 须显式声明 line-height: 1 对齐水平中轴线`);
  }
});

test("v1.3.0 第 4 批守卫：阅读页双栏对称居中、双模式追问面板、正文流末尾原位卡片与内外跳转严格区分", () => {
  const chatCss = readStripCssComments(path.join(ROOT, "src/styles/chat.css"));
  const outlineShellIdx = chatCss.indexOf(".reader-shell.has-outline {");
  assert.ok(outlineShellIdx >= 0, "chat.css 须在宽屏下定义 .reader-shell.has-outline 双栏整体居中网格");
  const { body: outlineShellBody } = extractBalancedBlock(chatCss, chatCss.indexOf("{", outlineShellIdx));
  assert.ok(
    /justify-content\s*:\s*center\b/.test(outlineShellBody) && /900px/.test(outlineShellBody),
    ".reader-shell.has-outline 须将 900px 正文列与右侧大纲作为双栏整体水平居中，消除默认 1360px 窗口左侧空洞",
  );

  const readerVue = fs.readFileSync(path.join(ROOT, "src/pages/ReaderPage.vue"), "utf8");
  assert.ok(
    readerVue.includes("ReaderStreamTailTasks") && readerVue.includes("'has-outline'"),
    "ReaderPage.vue 须在正文流末尾挂载 ReaderStreamTailTasks 并绑定 .has-outline",
  );

  const tailVue = fs.readFileSync(
    path.join(ROOT, "src/components/reader/ReaderStreamTailTasks.vue"),
    "utf8",
  );
  assert.ok(
    tailVue.includes("reader-inline-thinking-card") &&
      tailVue.includes("reader-inline-error-card") &&
      tailVue.includes("reader-inline-note-card"),
    "ReaderStreamTailTasks.vue 须包含原位思考中卡片、红底报错重试卡与原窗口留言卡",
  );

  const composerVue = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/reader/ReaderComposerPopover.vue"), "utf8"),
  );
  assert.ok(
    composerVue.includes('v-if="supportsDirectWake"') &&
      composerVue.includes("直接对话") &&
      composerVue.includes("跨助手协作") &&
      composerVue.includes("reader-composer-single-title"),
    "ReaderComposerPopover.vue 须按插件静态唤醒能力（supportsDirectWake）自动切换「直接对话 | 跨助手协作」二段与单面板模式",
  );

  const autoCollabVue = fs.readFileSync(
    path.join(ROOT, "src/components/AutoCollabDialog.vue"),
    "utf8",
  );
  assert.ok(
    autoCollabVue.includes("首轮协作任务（可选）") &&
      autoCollabVue.includes("initialTask:"),
    "AutoCollabDialog.vue 结对模式须提供可选首轮协作任务输入框并透传至主控结对配置",
  );

  const headerCardVue = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/reader/ReaderHeaderCard.vue"), "utf8"),
  );
  assert.ok(
    headerCardVue.includes("reader-external-open-btn"),
    "ReaderHeaderCard.vue 须将外部原生应用拉起按钮提级至右上角一级操作栏",
  );

  const createVue = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/CreateConversationDialog.vue"), "utf8"),
  );
  assert.ok(
    createVue.includes("绑定工程目录") &&
      createVue.includes("无工程（临时聊天）") &&
      createVue.includes("create-channel-grid"),
    "CreateConversationDialog.vue 须支持工程范围二选一与分叉通道选择卡片",
  );

  // 严格区分站内跳转（查看对话）与外部拉起（externalOpen.actionLabel），禁用含糊文案「打开原会话」「前往对话」
  const vueFiles = [
    path.join(ROOT, "src/App.vue"),
    ...listFiles("src/components", ".vue"),
    ...listFiles("src/pages", ".vue"),
  ];
  for (const file of vueFiles) {
    const template = extractTemplate(fs.readFileSync(file, "utf8"));
    for (const legacyCopy of ["打开原会话", "前往对话"]) {
      assert.ok(
        !template.includes(legacyCopy),
        `${path.relative(ROOT, file)} 不得残留混淆内外跳转的旧文案「${legacyCopy}」`,
      );
    }
  }

  const desktopMain = fs.readFileSync(path.join(ROOT, "desktop/main.mjs"), "utf8");
  assert.ok(
    desktopMain.includes("archive:open-external") &&
      desktopMain.includes("collectDeclaredExternalProtocols") &&
      !/codex:/i.test(desktopMain),
    "desktop/main.mjs 须通过动态插件清单解析受控外部协议并提供 archive:open-external IPC，禁止硬编码 codex:",
  );
});

test("V1.3 第 5 批静态守卫：roamer 安全协议、零 .origin 误判、多目录轻量展示与 1.3.6-beta.4 版本号", () => {
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    version: string;
  };
  assert.equal(pkgJson.version, "1.3.6-beta.4", "根 package.json 版本号须为 1.3.6-beta.4");

  const desktopMain = fs.readFileSync(path.join(ROOT, "desktop/main.mjs"), "utf8");
  assert.ok(
    desktopMain.includes("registerSchemesAsPrivileged") &&
      desktopMain.includes("protocol.handle") &&
      desktopMain.includes("isCanonicalRoamerAppUrl") &&
      !desktopMain.includes(".origin ==="),
    "desktop/main.mjs 须注册 roamer 特权安全协议并使用 isCanonicalRoamerAppUrl，严禁使用 .origin === 比较非特殊协议",
  );

  const workerSrc = fs.readFileSync(path.join(ROOT, "desktop/server-worker.mjs"), "utf8");
  assert.ok(
    workerSrc.includes("serveStatic: false") && workerSrc.includes("desktopAuthToken"),
    "desktop/server-worker.mjs 须关闭 HTTP 静态页面托管并启用每代内存密钥 desktopAuthToken",
  );

  const pluginCardTpl = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/plugins/PluginPackageCard.vue"), "utf8"),
  );
  assert.ok(
    pluginCardTpl.includes("添加附加目录") && pluginCardTpl.includes("自动发现"),
    "PluginPackageCard.vue 须支持轻量附加目录添加与隔离档案自动发现行",
  );

  const railTpl = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/overview/OverviewFilterRail.vue"), "utf8"),
  );
  assert.ok(
    railTpl.includes("来源档案") && railTpl.includes("profileGroups.length > 1"),
    "OverviewFilterRail.vue 仅在存在多个来源档案时展示来源档案筛选组",
  );
  const fixedTopIdx = railTpl.indexOf("overview-rail-fixed-top");
  const scrollBodyIdx = railTpl.indexOf("overview-rail-scroll-body");
  const cliChipIdx = railTpl.indexOf("overview-rail-cli-chip");
  assert.ok(
    fixedTopIdx >= 0 && scrollBodyIdx > fixedTopIdx && cliChipIdx > fixedTopIdx && cliChipIdx < scrollBodyIdx,
    "OverviewFilterRail.vue 须将「新建对话」与「含 CLI 会话」筛选芯片置于顶部固定区 overview-rail-fixed-top 内，不随下半段目录列表滚走",
  );
  const toolbarTpl = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/overview/OverviewFilterToolbar.vue"), "utf8"),
  );
  assert.ok(
    !railTpl.includes("UiCheckbox") && !toolbarTpl.includes("UiCheckbox"),
    "总览页筛选栏与侧轨严禁混搭裸复选框 UiCheckbox，CLI 会话范围统一使用 UiChip 表达选态",
  );

  const overviewCss = readStripCssComments(path.join(ROOT, "src/styles/overview.css"));
  for (const scrollerSel of [".overview-rail-scroll-body", ".overview-cards-scroller"]) {
    assert.ok(
      overviewCss.includes(scrollerSel) && overviewCss.includes("overscroll-behavior: contain"),
      `overview.css 须包含独立滚动区 ${scrollerSel} 并声明 overscroll-behavior: contain 隔离左右滚轮`,
    );
  }

  const aboutSrc = fs.readFileSync(path.join(ROOT, "src/components/AboutDialog.vue"), "utf8");
  assert.ok(
    !aboutSrc.includes("const releaseHighlights") &&
      !aboutSrc.includes("settings-group") &&
      aboutSrc.includes("replayOnboarding") &&
      aboutSrc.includes("replayFeatureGuide") &&
      aboutSrc.includes('title="功能引导"') &&
      aboutSrc.includes("重新开始") &&
      aboutSrc.includes("本版新功能") &&
      !aboutSrc.includes("重新开始新手引导") &&
      aboutSrc.includes("隐私政策") &&
      aboutSrc.includes("开源许可"),
    "AboutDialog.vue 须采用无同行重复词的精简引导操作，并将引导、隐私政策与开源许可归入同级列表",
  );
  const releaseDialogPath = path.join(ROOT, "src/components/ReleaseNotesDialog.vue");
  assert.equal(fs.existsSync(releaseDialogPath), true, "须提供独立 ReleaseNotesDialog.vue 组件");
  const releaseDialogTpl = extractTemplate(fs.readFileSync(releaseDialogPath, "utf8"));
  assert.ok(
    !releaseDialogTpl.includes("settings-group") &&
      !releaseDialogTpl.includes("settings-row") &&
      releaseDialogTpl.includes("release-notes-floating-close") &&
      releaseDialogTpl.includes("release-notes-action-btn"),
    "ReleaseNotesDialog.vue 须采用纵向无框阅读流与通栏次级按钮，禁用 settings-group 框套框表格",
  );

  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  const layoutCss = readStripCssComments(path.join(ROOT, "src/styles/layout.css"));
  const thumbRuleMatch = componentsCss.match(/\.md3e-overlay-scrollbar-thumb\s*\{[^}]*z-index:\s*(\d+)/);
  const headerRuleMatch = layoutCss.match(/\.app-header\s*\{[^}]*z-index:\s*(\d+)/);
  const menuRuleMatch = layoutCss.match(/\.source-dropdown-menu\s*\{[^}]*z-index:\s*(\d+)/);
  assert.ok(thumbRuleMatch && headerRuleMatch && menuRuleMatch, "须显式声明悬浮滚动条、顶栏与数据源下拉菜单的 z-index");
  const thumbZ = Number(thumbRuleMatch[1]);
  const headerZ = Number(headerRuleMatch[1]);
  const menuZ = Number(menuRuleMatch[1]);
  assert.ok(
    thumbZ < headerZ && thumbZ < menuZ,
    `页面级悬浮滚动条 z-index (${thumbZ}) 必须严格低于顶栏 (${headerZ}) 与下拉菜单 (${menuZ})，防止滚动条穿透浮层菜单`,
  );
});

test("确认类弹窗必须使用 UiDialog confirm 官方变体，禁用自造小弹窗尺寸类名", () => {
  for (const relPath of [
    "src/components/ClosePromptDialog.vue",
    "src/components/RestartConfirmDialog.vue",
    "src/components/ClientRestartDialog.vue",
    "src/components/StopTaskConfirmDialog.vue",
  ]) {
    const tpl = extractTemplate(fs.readFileSync(path.join(ROOT, relPath), "utf8"));
    assert.ok(
      /<UiDialog\b[^>]*\bvariant="confirm"/.test(tpl),
      `${relPath} 确认弹窗必须使用 <UiDialog variant="confirm">（WinUI 3 ContentDialog / M3 Basic Dialog）`,
    );
  }
  assert.equal(
    fs.existsSync(path.join(ROOT, "src/components/ActiveTaskConfirmDialog.vue")),
    false,
    "所有退出/活跃任务确认统一收口到 ClosePromptDialog.vue，禁止并存多套退出提示组件",
  );
  const componentsCss = readStripCssComments(path.join(ROOT, "src/styles/components.css"));
  const fluentCss = readStripCssComments(path.join(ROOT, "src/styles/fluent2.css"));
  assert.ok(
    !componentsCss.includes(".md3e-dialog--sm") && !fluentCss.includes(".md3e-dialog--sm"),
    "禁止在样式表中私造 .md3e-dialog--sm 绕过 UiDialog confirm 官方变体",
  );
  assert.ok(
    !componentsCss.includes(".md3e-confirm-task-warn") && !fluentCss.includes(".md3e-confirm-task-warn"),
    "旧版 .md3e-confirm-task-warn 告警条已由新版任务摘要卡取代，禁止残留死样式",
  );

  // 1) 四个确认弹窗统一禁止内联 style，且 ClientRestartDialog 活跃任务复用 active-task-summary-card、command-bar 单强调色
  for (const relPath of [
    "src/components/ClosePromptDialog.vue",
    "src/components/RestartConfirmDialog.vue",
    "src/components/ClientRestartDialog.vue",
    "src/components/StopTaskConfirmDialog.vue",
  ]) {
    const tpl = extractTemplate(fs.readFileSync(path.join(ROOT, relPath), "utf8"));
    assert.ok(
      !/\s:?style\s*=/.test(tpl),
      `${relPath} 确认弹窗模板严禁手写内联 style / :style`,
    );
  }
  const clientRestartTpl = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/ClientRestartDialog.vue"), "utf8"),
  );
  assert.ok(
    clientRestartTpl.includes("active-task-summary-card"),
    "ClientRestartDialog.vue 活跃任务提示须复用统一 UiCard active-task-summary-card",
  );
  const cmdBarMatch = clientRestartTpl.match(
    /dialogLayout === 'command-bar'[\s\S]*?<template v-else>/,
  );
  assert.ok(cmdBarMatch, "ClientRestartDialog.vue 须区分 WinUI 3 command-bar 与 MD3 choice 底栏");
  const accentCountInCmdBar = (
    cmdBarMatch[0].match(/:?tone="(?:danger|primary|primaryTone)"/g) ?? []
  ).length;
  assert.equal(
    accentCountInCmdBar,
    1,
    "WinUI 3 ContentDialog command-bar 底栏最多只能有一个强调色主按钮，禁止双红按钮并排",
  );
  const stopConfirmTpl = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/components/StopTaskConfirmDialog.vue"), "utf8"),
  );
  const stopCmdBarMatch = stopConfirmTpl.match(
    /dialogLayout === 'command-bar'[\s\S]*?<template v-else>/,
  );
  assert.ok(stopCmdBarMatch, "StopTaskConfirmDialog.vue 须区分 WinUI 3 command-bar 与 MD3 choice 底栏");
  const stopAccentCount = (
    stopCmdBarMatch[0].match(/:?tone="(?:danger|primary|primaryTone)"/g) ?? []
  ).length;
  assert.equal(
    stopAccentCount,
    1,
    "StopTaskConfirmDialog.vue command-bar 底栏最多只能有一个强调色主按钮",
  );

  // 2) .md3e-alert--info / --success / --warning / --error 严禁绕过 --ui-alert-* 硬写 color-mix 或 --m3-*
  for (const alertMod of [
    ".md3e-alert--info {",
    ".md3e-alert--success {",
    ".md3e-alert--warning {",
    ".md3e-alert--error {",
  ]) {
    const idx = componentsCss.indexOf(alertMod);
    assert.ok(idx >= 0, `components.css 缺少 ${alertMod}`);
    const { body } = extractBalancedBlock(componentsCss, componentsCss.indexOf("{", idx));
    assert.ok(
      !body.includes("color-mix(") && !body.includes("var(--m3-"),
      `${alertMod} 须全量消费主题引擎派生的 var(--ui-alert-*) 契约令牌，禁止静态样式表手写混色或跨层直引 --m3-*`,
    );
  }

  // 3) 列表无筛选结果须使用 UiEmptyState，避免与顶栏下方提示条叠成双横幅
  const overviewTpl = extractTemplate(
    fs.readFileSync(path.join(ROOT, "src/pages/SourceOverviewPage.vue"), "utf8"),
  );
  assert.ok(
    /<UiEmptyState[^>]*没有符合当前筛选条件的记录/.test(overviewTpl),
    "SourceOverviewPage.vue 无筛选匹配记录时须使用 UiEmptyState 而非全宽 UiAlert 横幅",
  );
});
