import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { shouldResetCloseListenerOnNavigation } from "../desktop/roamer-protocol.mjs";

const ROOT = process.cwd();

test("shouldResetCloseListenerOnNavigation 仅在主框架跨文档导航时重置关闭监听标记", () => {
  assert.equal(shouldResetCloseListenerOnNavigation({ isMainFrame: true, isInPlace: true }), false);
  assert.equal(shouldResetCloseListenerOnNavigation({ isMainFrame: false, isInPlace: false }), false);
  assert.equal(shouldResetCloseListenerOnNavigation({ isMainFrame: false, isInPlace: true }), false);
  assert.equal(shouldResetCloseListenerOnNavigation({ isMainFrame: true, isInPlace: false }), true);
  assert.equal(shouldResetCloseListenerOnNavigation(null), false);

  const mainSrc = fs.readFileSync(path.join(ROOT, "desktop/main.mjs"), "utf-8");
  assert.ok(
    !mainSrc.includes('on("did-start-loading"'),
    "desktop/main.mjs 不得再监听 did-start-loading 重置 closePromptListenerReady，避免 SPA 路由跳转误清标记",
  );
  assert.ok(
    mainSrc.includes('on("did-start-navigation"') &&
      mainSrc.includes("shouldResetCloseListenerOnNavigation") &&
      mainSrc.includes('on("render-process-gone"'),
    "desktop/main.mjs 须通过 did-start-navigation + shouldResetCloseListenerOnNavigation 与 render-process-gone 管理关闭监听状态",
  );
});

test("阅读页轮次大纲滚轮闭环、远端浏览脱钩与悬浮滚动条防抢占契约", () => {
  const outlineSrc = fs.readFileSync(
    path.join(ROOT, "src/components/reader/ReaderTurnOutline.vue"),
    "utf-8",
  );
  assert.ok(
    outlineSrc.includes("isDetached") &&
      outlineSrc.includes("isPointerInside") &&
      outlineSrc.includes("onOutlineCardWheel") &&
      outlineSrc.includes("recenterToActiveTurn") &&
      outlineSrc.includes("dataset.programmaticScroll") &&
      outlineSrc.includes("syncedConversationFirstId"),
    "ReaderTurnOutline.vue 须实现整卡滚轮闭环、悬停保护、远端浏览脱钩与一键归位、首次挂载同步，并标记程序化跟滚",
  );

  const overlaySrc = fs.readFileSync(
    path.join(ROOT, "src/components/OverlayScrollThumb.vue"),
    "utf-8",
  );
  assert.ok(
    overlaySrc.includes('el.dataset.programmaticScroll === "1"'),
    "OverlayScrollThumb.vue 须忽略程序化滚动事件，防止大纲自动跟滚抢占正文悬浮滚动条",
  );

  const viewportSrc = fs.readFileSync(
    path.join(ROOT, "src/composables/useReaderViewport.ts"),
    "utf-8",
  );
  assert.ok(
    !viewportSrc.includes("VIEWPORT_ANCHOR_TOP = 124") &&
      viewportSrc.includes("getViewportReadingAnchorY") &&
      viewportSrc.includes(".reader-outline-aside"),
    "useReaderViewport.ts 须将轮次过线判定线下移至主阅读视线区并在滚轮解锁时排除大纲区域",
  );

  const chatCss = fs.readFileSync(path.join(ROOT, "src/styles/chat.css"), "utf-8");
  assert.ok(
    chatCss.includes("overscroll-behavior: contain") &&
      chatCss.includes("top: 20px;") &&
      chatCss.includes(".reader-outline-count.is-detached"),
    "chat.css 须为轮次大纲补齐 overscroll-behavior: contain、top: 20px 吸顶对齐及脱钩态计数样式",
  );
});

test("ModelConfigPicker 遵循 Positioner/Surface 分离、单选中指示器与同名 ID 去重契约", () => {
  const pickerSrc = fs.readFileSync(
    path.join(ROOT, "src/components/collab/ModelConfigPicker.vue"),
    "utf-8",
  );
  assert.ok(
    !pickerSrc.includes("md3e-menu-surface md3e-model-grouped-menu") &&
      pickerSrc.includes("distinctRawLabel") &&
      pickerSrc.includes('class="md3e-menu-item-check"'),
    "ModelConfigPicker.vue 须剥离外层 .md3e-menu-surface、按主题变量控制选中对勾并省略同名原始 ID 重复回显",
  );

  const componentsCss = fs.readFileSync(path.join(ROOT, "src/styles/components.css"), "utf-8");
  assert.ok(
    componentsCss.includes(".md3e-menu-item-check") &&
      componentsCss.includes("var(--ui-flyout-bg)") &&
      componentsCss.includes("var(--ui-flyout-border-color)") &&
      componentsCss.includes("var(--ui-flyout-split-inner-radius)") &&
      componentsCss.includes("transform: none;"),
    "components.css 须通过 --ui-* 语义令牌驱动分体双卡材质与选中标显隐，且菜单动画终帧使用 transform: none 避免形成 Backdrop Root",
  );
});
