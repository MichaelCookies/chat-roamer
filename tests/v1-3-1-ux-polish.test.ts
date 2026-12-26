import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  sanitizeExportPdfFilename,
  shouldResetCloseListenerOnNavigation,
} from "../desktop/roamer-protocol.mjs";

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

test("PDF 导出默认文件名清洗与桌面端原生直出/外部协议白名单契约", () => {
  assert.equal(sanitizeExportPdfFilename("Antigravity 跨助手协作联调"), "Antigravity 跨助手协作联调.pdf");
  assert.equal(sanitizeExportPdfFilename('feat: A/B <测试>*?"|...  '), "feat A B 测试.pdf");
  assert.equal(sanitizeExportPdfFilename("already-named.PDF"), "already-named.pdf");
  assert.equal(sanitizeExportPdfFilename("CON"), "conversation.pdf");
  assert.equal(sanitizeExportPdfFilename("   ...   "), "conversation.pdf");

  const mainSrc = fs.readFileSync(path.join(ROOT, "desktop/main.mjs"), "utf-8");
  assert.ok(
    mainSrc.includes('ipcMain.handle("archive:export-pdf"') &&
      mainSrc.includes("dialog.showSaveDialog") &&
      mainSrc.includes("/__roamer_pdf_doc__/") &&
      mainSrc.includes("javascript: false") &&
      mainSrc.includes("printWin.webContents.printToPDF") &&
      !mainSrc.includes("mainWindow.webContents.printToPDF"),
    "desktop/main.mjs 须通过独立离屏隐藏窗口（javascript: false）渲染纯净文档导出 PDF，严禁直接打印主窗口",
  );
  const allowlistBlock = mainSrc.slice(
    mainSrc.indexOf("function collectDeclaredExternalProtocols()"),
    mainSrc.indexOf("function shouldOpenExternally("),
  );
  assert.ok(
    !allowlistBlock.includes("deepLinkPrefixes"),
    "collectDeclaredExternalProtocols 不得再将仅供站内跳转的 deepLinkPrefixes 混入系统外部拉起白名单",
  );

  const headerVue = fs.readFileSync(
    path.join(ROOT, "src/components/reader/ReaderHeaderCard.vue"),
    "utf-8",
  );
  const exportMenuVue = fs.readFileSync(
    path.join(ROOT, "src/components/reader/ReaderExportMenu.vue"),
    "utf-8",
  );
  assert.ok(
    headerVue.includes("<ReaderExportMenu") &&
      exportMenuVue.includes("导出 PDF (.pdf)") &&
      exportMenuVue.includes('<div class="md3e-menu-group">导出选项</div>') &&
      exportMenuVue.includes(':checked="readerExport.sharedExportOptions[opt.key]"') &&
      !exportMenuVue.includes("打印 / 另存为 PDF"),
    "ReaderExportMenu.vue 导出菜单应将导出动作置顶（含导出 PDF (.pdf)）并用轻量菜单勾选项呈现共享「导出选项」",
  );

  const readerVue = fs.readFileSync(path.join(ROOT, "src/pages/ReaderPage.vue"), "utf-8");
  const pdfDocSrc = fs.readFileSync(path.join(ROOT, "src/lib/pdf-document.ts"), "utf-8");
  assert.ok(
    readerVue.includes("buildPdfDocumentHtml") &&
      readerVue.includes("printHtmlInHiddenIframe") &&
      !readerVue.includes("window.print()"),
    "ReaderPage.vue 导出 PDF 须走纯净文档生成与离屏窗口/隐藏 iframe 打印，不再直接对主界面调用 window.print()",
  );
  assert.ok(
    pdfDocSrc.includes("includeThoughts") &&
      pdfDocSrc.includes("includeGrounding") &&
      pdfDocSrc.includes("includeMetadata") &&
      pdfDocSrc.includes("md-code-copy"),
    "pdf-document.ts 须支持思考过程、联网溯源与模型时间元信息开关并清除代码块复制按钮",
  );

  const layoutCss = fs.readFileSync(path.join(ROOT, "src/styles/layout.css"), "utf-8");
  assert.ok(
    layoutCss.includes("@media screen and (max-width: 767.98px)") &&
      layoutCss.includes("min-width: 0 !important;"),
    "layout.css 窄屏保护须限定为 @media screen，避免 A4 打印视口 (<768px) 将 .app-shell 隐藏导致 PDF 全空白",
  );

  const mdSrc = fs.readFileSync(path.join(ROOT, "src/lib/markdown.ts"), "utf-8");
  assert.ok(
    mdSrc.includes("sanitizeNonHtmlAngleBrackets") &&
      mdSrc.includes("agent-embed") &&
      mdSrc.includes("plugin-card") &&
      mdSrc.includes("markedInstance.parseInline(inner)") &&
      mdSrc.includes('src.indexOf("\\\\(")'),
    "markdown.ts 须转义非白名单尖括号防吃字、将内嵌草图/插件卡转为可读占位、支持中文标点加粗嵌套解析及 \\(...\\)/\\[...\\] 公式",
  );

  const proseCss = fs.readFileSync(path.join(ROOT, "src/styles/prose.css"), "utf-8");
  assert.ok(
    proseCss.includes("overflow-wrap: anywhere;") && proseCss.includes(".md-embed-chip"),
    "prose.css 须允许长文件引用换行并提供 .md-embed-chip 占位样式",
  );

  const msgVue = fs.readFileSync(path.join(ROOT, "src/components/ConversationMessage.vue"), "utf-8");
  assert.ok(
    !msgVue.includes('!props.message.text.includes("```")') &&
      msgVue.includes("annotation-approval-row"),
    "ConversationMessage.vue 须不限于反引号围栏挂载代码工具栏，并渲染文档批准卡片样式",
  );
});
