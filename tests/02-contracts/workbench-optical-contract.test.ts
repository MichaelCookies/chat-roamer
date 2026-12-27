import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { PluginHost } from "../../core/plugin-host";
import { validatePluginManifest } from "../../core/plugin-manifest";
import { LocalMetaStore } from "../../server/meta-store";
import { BUILTIN_SOURCE_PLUGINS } from "../../server/providers/builtin";
import { PackageSource } from "../../server/providers/package-source";
import { SourcePluginRegistry } from "../../server/providers/registry";
import {
  exportConversationToPlainText,
  extractExportTurns,
  sliceConversationDetailForExport,
} from "../../shared/conversation-export";
import { exportConversationToMarkdown } from "../../shared/markdown-export";
import {
  deduplicatePreviewAgainstTitle,
  extractMailHeadline,
  extractMailRestExcerpt,
} from "../../shared/mail-display";
import {
  compileThemeCss,
  compileThemeTokenPayload,
  materializeDefaultSchemesForStylePack,
  resolveThemeCapabilityAttrs,
} from "../../shared/theme";
import { validateTier2TokenPayload } from "../../shared/theme-contract";
import { compileDeclarativeThemePack } from "../../shared/theme-schema";
import type { ConversationDetail } from "../../shared/types";

const ROOT = process.cwd();

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("插件声明式工作台排布契约（workbench）：四源差异化正向闭环与越权/逃生口负向拦截", (t) => {
  const dataDir = makeTempDir(t, "wb-contract-");
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, { dataDir });
  t.after(() => registry.pluginHost.dispose());

  const byId = new Map(registry.listPlugins().map((s) => [s.id, s.workbench]));
  assert.deepEqual(byId.get("aistudio"), {
    shellPreset: "gallery-archive",
    listItemStyle: "editorial-card",
    readerHeaderStyle: "document-brief",
    outlinePlacement: "right-rail",
    defaultGrouping: "flat",
    defaultMasterPaneOpen: true,
  });
  assert.deepEqual(byId.get("codex"), {
    shellPreset: "split-tree",
    listItemStyle: "compact-code",
    readerHeaderStyle: "compact-inline",
    outlinePlacement: "right-rail",
    defaultGrouping: "workspace",
    defaultMasterPaneOpen: true,
  });
  assert.deepEqual(byId.get("claude"), {
    shellPreset: "split-timeline",
    listItemStyle: "conversational",
    readerHeaderStyle: "compact-inline",
    outlinePlacement: "right-rail",
    defaultGrouping: "time",
    defaultMasterPaneOpen: true,
  });
  assert.deepEqual(byId.get("antigravity"), {
    shellPreset: "split-timeline",
    listItemStyle: "agent-trajectory",
    readerHeaderStyle: "trajectory-strip",
    outlinePlacement: "right-rail",
    defaultGrouping: "time",
    defaultMasterPaneOpen: true,
  });

  // 负向破坏测试：严禁私塞野生 CSS/HTML 逃生口、非法枚举或向导出插件挂载 workbench
  const baseSource = {
    schemaVersion: 1,
    id: "custom-wb",
    name: "Custom WB",
    title: "Custom WB",
    version: "1.0.0",
    description: "Workbench negative validation",
    kind: "source",
    main: "main.js",
    icon: "icon.svg",
    permissions: ["read_sessions"],
  };

  for (const invalidWorkbench of [
    { rawCss: ".wb { color: red; }" },
    { customTemplate: "<div>hack</div>" },
    { unstyled: true },
    { shellPreset: "freeform-canvas" },
    { listItemStyle: "raw-html" },
    { readerHeaderStyle: "giant-hero" },
    { outlinePlacement: "floating-island" },
    { defaultGrouping: "random" },
    { defaultMasterPaneOpen: "yes" },
  ]) {
    assert.throws(
      () => validatePluginManifest({ ...baseSource, workbench: invalidWorkbench }),
      /插件清单字段无效/,
      `负向测试未拦截非法 workbench：${JSON.stringify(invalidWorkbench)}`,
    );
  }

  const exporterManifest = {
    schemaVersion: 1,
    id: "bad-exporter",
    name: "Bad Exporter",
    title: "Bad Exporter",
    version: "1.0.0",
    description: "Exporter with workbench",
    kind: "exporter",
    main: "main.js",
    icon: "icon.svg",
    permissions: [],
    workbench: { shellPreset: "split-timeline" },
    exporterSpec: {
      formatId: "txt",
      label: "Plain Text",
      fileExtension: ".txt",
      mimeType: "text/plain",
    },
  };
  assert.throws(
    () => validatePluginManifest(exporterManifest),
    /插件清单字段无效/,
    "导出插件不得声明数据源工作台 workbench",
  );
});

test("主题空间导航与沉浸光感光学契约（immersive + navChrome）：正向派生与非法越界负向拦截", () => {
  // 正向：模拟鸿蒙 7 沉浸光感风格包（immersive + specularRimStrength + ambientGlowStrength + rail-pill）
  const compiled = compileDeclarativeThemePack({
    schemaVersion: 1,
    kind: "style-pack",
    id: "harmony-immersive-preview",
    name: "沉浸光感预览",
    colorSystem: "default",
    craft: {
      surfaceMaterial: "immersive",
      controlChrome: "md3",
      navChrome: "rail-pill",
      backdropBlur: 28,
      cardOpacity: 78,
      specularRimStrength: 32,
      ambientGlowStrength: 24,
      flyoutRadius: 20,
    },
  });
  assert.ok(compiled.stylePack);
  const pkg = materializeDefaultSchemesForStylePack(compiled.stylePack!)[0];
  const attrs = resolveThemeCapabilityAttrs(pkg);
  assert.equal(attrs["data-surface-material"], "immersive");
  assert.equal(attrs["data-nav-chrome"], "rail-pill");

  const payload = compileThemeTokenPayload(pkg);
  validateTier2TokenPayload(payload);
  assert.equal(payload.shared["--ui-rail-width"], "64px");
  assert.ok(payload.shared["--ui-specular-rim"].includes("32%"));
  assert.ok(payload.shared["--ui-ambient-glow"].includes("24%"));
  assert.ok(payload.shared["--ui-dock-bar-backdrop"].includes("blur("));

  const css = compileThemeCss(pkg);
  assert.ok(css.includes("--ui-dock-bar-bg:"));
  assert.ok(css.includes("--ui-rail-bg:"));

  // 负向破坏测试：拒绝非法 navChrome 与越界光学强度
  const basePack = {
    schemaVersion: 1,
    kind: "style-pack",
    id: "neg-optical",
    name: "Neg Optical",
    colorSystem: "default",
  };
  for (const badCraft of [
    { navChrome: "floating-orb" },
    { specularRimStrength: -1 },
    { specularRimStrength: 101 },
    { ambientGlowStrength: 999 },
    { ambientGlowStrength: "20%" },
    { unstyled: true },
  ]) {
    assert.throws(
      () => compileDeclarativeThemePack({ ...basePack, craft: badCraft }),
      /仅允许|必须在|禁止|未授权|数字/,
      `负向测试未拦截非法光学/导航参数：${JSON.stringify(badCraft)}`,
    );
  }
});

test("PackageSource.updateConversationMeta 命中摘要键缓存时零 readDetail Worker 调用", async (t) => {
  const dataDir = makeTempDir(t, "meta-fastpath-");
  const pluginsDir = path.join(dataDir, "plugins");
  const pluginDir = path.join(pluginsDir, "fastmeta");
  const archiveDir = path.join(dataDir, "archive");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.mkdirSync(archiveDir, { recursive: true });

  fs.writeFileSync(
    path.join(pluginDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "fastmeta",
      name: "FastMeta",
      title: "FastMeta",
      version: "1.0.0",
      description: "Verify O(1) metadata update without readDetail",
      kind: "source",
      main: "main.js",
      icon: "icon.svg",
      permissions: ["read_sessions"],
      metadataKey: "filename",
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(pluginDir, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20"/></svg>',
    "utf8",
  );
  // 若 updateConversationMeta 错误回退调用 readDetail，此钩子将直接抛错使测试失败
  fs.writeFileSync(
    path.join(pluginDir, "main.js"),
    `exports.scanSummaries = () => [{
      stamp: "1",
      summary: {
        id: "conv-fast-1",
        source: "fastmeta",
        filename: "note-alpha.json",
        title: "Fast Meta Note",
        model: "m1",
        modelLabel: "M1",
        sizeBytes: 128,
        updatedAt: "2026-12-25T00:00:00.000Z",
        startedAt: "2026-12-25T00:00:00.000Z",
        endedAt: "2026-12-25T00:00:00.000Z",
        preview: "preview",
        hasSystemInstruction: false,
        searchEnabled: false,
        stats: { turnCount: 1, userMessageCount: 1, modelMessageCount: 1, thoughtCount: 0, groundingCount: 0, attachmentCount: 0, userTokens: 1, modelTokens: 1, thoughtTokens: 0, totalTokens: 2 },
        meta: { starred: false, tags: [], note: "" }
      }
    }];
    exports.readDetail = () => { throw new Error("FORBIDDEN_SLOW_READ_DETAIL_ON_META_PATCH"); };`,
    "utf8",
  );

  const host = new PluginHost({ dataDir, builtinDir: pluginsDir });
  t.after(() => host.dispose());
  host.configureSource("fastmeta", true, archiveDir);

  const metaStore = new LocalMetaStore(dataDir);
  const src = new PackageSource(host.manifest("fastmeta")!, archiveDir, metaStore, host);
  const list = await src.listConversations();
  assert.equal(list.items.length, 1);

  const updated = await src.updateConversationMeta("conv-fast-1", { starred: true, note: "秒级标记" });
  assert.ok(updated);
  assert.equal(updated.starred, true);
  assert.equal(updated.note, "秒级标记");
});

test("队列卡片单段长消息去重、全局弹窗互斥协调与 Ctrl+K 真全局默认作用域静态门禁", () => {
  const longSingleLine =
    "请核对 Antigravity IDE 会话在 cannotWakeHint 场景下的提示条位置，确认用户无需深入二级弹窗即可一键复制口令并完成回填验证。";
  const headline = extractMailHeadline(longSingleLine, 68);
  const rest = extractMailRestExcerpt(longSingleLine, 68);
  assert.ok(headline.endsWith("…"));
  assert.ok(!rest.includes(headline.slice(0, 20)), "单段长消息摘要严禁重复打印主标题已展示的前缀");
  assert.ok(rest.startsWith("…"), "单段超长消息摘要应仅承接截断点之后的剩余文本");

  const appVue = fs.readFileSync(path.join(ROOT, "src/App.vue"), "utf8");
  assert.ok(
    appVue.includes("function openExclusiveModal(") &&
      appVue.includes("AppSourceRail") &&
      appVue.includes("WorkbenchMasterPane"),
    "App.vue 须通过 openExclusiveModal 互斥管理全局弹窗，并挂载 AppSourceRail 与 WorkbenchMasterPane",
  );

  const searchVue = fs.readFileSync(path.join(ROOT, "src/components/SearchDialog.vue"), "utf8");
  assert.ok(
    !searchVue.includes("route.params.sourceId") &&
      searchVue.includes("stripMarkdownForPreview"),
    "SearchDialog.vue 在多源启用时必须默认检索全部来源（all），不得被当前路由 sourceId 锁定在单源，且须清洗摘要 Markdown 符号",
  );

  const dockVue = fs.readFileSync(path.join(ROOT, "src/components/reader/ReaderFloatingDock.vue"), "utf8");
  assert.ok(
    dockVue.includes("引用并新建对话") && dockVue.includes("继续提问"),
    "ReaderFloatingDock.vue 流式停靠底栏右侧须统一归拢「引用并新建对话」与「继续提问」续接操作",
  );

  // 全高贯通左轨与零重复源导航门禁（正向 + 负向拦截）
  const headerVue = fs.readFileSync(path.join(ROOT, "src/components/AppHeader.vue"), "utf8");
  assert.ok(
    !headerVue.includes("source-switcher") &&
      !headerVue.includes("source-dropdown-menu") &&
      !headerVue.includes('kind="plugin"'),
    "AppHeader.vue 严禁重复挂载数据源图标或源下拉切换菜单，一级数据源切换唯一归口于全高 AppSourceRail",
  );
  const railIdxInShell = appVue.indexOf("<AppSourceRail");
  const workspaceColIdx = appVue.indexOf('class="app-workspace-column"');
  const headerIdxInShell = appVue.indexOf("<AppHeader");
  assert.ok(
    railIdxInShell >= 0 && workspaceColIdx > railIdxInShell && headerIdxInShell > workspaceColIdx,
    "App.vue 须采用全高贯通左轨（AppSourceRail 位于 app-workspace-column 左侧外层，AppHeader 仅横跨右侧工作区列）",
  );
  const masterVue = fs.readFileSync(path.join(ROOT, "src/components/workbench/WorkbenchMasterPane.vue"), "utf8");
  const masterHeaderMatch = masterVue.match(/<header class="wb-master-header">([\s\S]*?)<\/header>/);
  assert.ok(
    masterHeaderMatch && !masterHeaderMatch[1].includes("{{ plugin.name }}"),
    "WorkbenchMasterPane.vue 头部严禁第三次重复打印数据源名称 {{ plugin.name }}",
  );

  // 会话卡片与工作台主栏标题/摘要复读去重校验
  assert.equal(
    deduplicatePreviewAgainstTitle(
      "审查跨助手投递信箱（Mailbox）在目标进程忙碌或异常中断时的状态流转 UX",
      "审查跨助手投递信箱（Mailbox）在目标进程忙碌或异常中断时的状态流转 UX。",
    ),
    "",
    "与标题完全一致的摘要必须隐藏，不得原样复读第二遍",
  );
  assert.equal(
    deduplicatePreviewAgainstTitle(
      "校验 MD3E 与 WinUI 3 控件圆角及按钮对称内边距规范。",
      "校验 MD3E 与 WinUI 3 控件圆角及按钮对称...",
    ),
    "",
    "仅截取标题前半句的短摘要必须隐藏",
  );
  assert.equal(
    deduplicatePreviewAgainstTitle(
      "检查 Electron 隐藏到系统托盘前 Top Layer...",
      "检查 Electron 隐藏到系统托盘前 Top Layer dialog 残帧清理时序与双帧等待。",
    ),
    "…dialog 残帧清理时序与双帧等待。",
    "超出截断标题的长摘要应仅续接后半句，不重复开头",
  );
  assert.equal(
    deduplicatePreviewAgainstTitle(
      "Fluent2_与_HarmonyOS_沉浸光感令牌映射研究",
      "如果我们当前桌面端采用 Fluent WinUI 3 蓝色基调，设计令牌层该如何解耦？",
    ),
    "如果我们当前桌面端采用 Fluent WinUI 3 蓝色基调，设计令牌层该如何解耦？",
    "与标题不同的真实正文摘要必须完整保留",
  );
});

test("对话全量与指定轮次/角色导出裁剪、纯文本/Markdown 输出及顶栏滚动唯一接力门禁", () => {
  const sampleDetail: ConversationDetail = {
    id: "exp-1",
    source: "aistudio",
    filename: "exp-1.json",
    title: "三层设计令牌与导出裁剪验证",
    model: "gemini-2.5-pro",
    modelLabel: "Gemini 2.5 Pro",
    sizeBytes: 2048,
    updatedAt: "2026-12-25T08:00:00Z",
    preview: "第一轮提问",
    hasSystemInstruction: true,
    systemInstruction: "保持严谨简洁。",
    searchEnabled: false,
    environmentInfo: [],
    citations: [],
    pendingInputs: [],
    meta: { starred: false, tags: [], note: "" },
    stats: {
      turnCount: 3,
      userMessageCount: 3,
      modelMessageCount: 3,
      thoughtCount: 1,
      groundingCount: 0,
      attachmentCount: 0,
      toolCallCount: 0,
      totalTokens: 600,
      userTokens: 150,
      modelTokens: 400,
      thoughtTokens: 50,
      charCount: 120,
    },
    messages: [
      { id: "u1", role: "user", turnNumber: 1, text: "第 1 轮：前期环境排查", tokenCount: 40 },
      {
        id: "m1",
        role: "model",
        turnNumber: 1,
        text: "第 1 轮回复：环境无异常",
        tokenCount: 100,
        thought: { text: "先查端口占用", tokenCount: 50, steps: [] },
      },
      { id: "u2", role: "user", turnNumber: 2, text: "第 2 轮：设计令牌分层方案", tokenCount: 50 },
      { id: "m2", role: "model", turnNumber: 2, text: "第 2 轮回复：拆分为几何、色彩与光学三层", tokenCount: 160 },
      { id: "u3", role: "user", turnNumber: 3, text: "第 3 轮：给出最终导出契约", tokenCount: 60 },
      { id: "m3", role: "model", turnNumber: 3, text: "第 3 轮回复：统一按 ConversationDetail 切片下发", tokenCount: 140 },
    ],
  };

  const turns = extractExportTurns(sampleDetail);
  assert.equal(turns.length, 3);
  assert.deepEqual(
    turns.map((t) => t.turnNumber),
    [1, 2, 3],
  );

  // 仅挑选第 2、3 轮且「仅 AI 回复」
  const slicedModelOnly = sliceConversationDetailForExport(sampleDetail, {
    turns: [2, 3],
    roleScope: "model",
  });
  assert.equal(slicedModelOnly.messages.length, 2);
  assert.equal(slicedModelOnly.stats.turnCount, 2);
  assert.equal(slicedModelOnly.stats.userMessageCount, 0);
  assert.equal(slicedModelOnly.stats.modelMessageCount, 2);
  assert.equal(slicedModelOnly.stats.totalTokens, 300);

  const txtRes = exportConversationToPlainText(
    slicedModelOnly,
    { includeThoughts: false, includeGrounding: true, includeMetadata: false },
    { filenameSuffix: "节选2轮-仅回复" },
  );
  assert.ok(txtRes.suggestedFilename.endsWith("-节选2轮-仅回复.txt"));
  assert.ok(txtRes.content.includes("【第 2 轮 - AI 回复】"));
  assert.ok(txtRes.content.includes("拆分为几何、色彩与光学三层"));
  assert.ok(!txtRes.content.includes("第 1 轮"));
  assert.ok(!txtRes.content.includes("设计令牌分层方案"), "仅 AI 回复模式下不得混入用户提问正文");

  const mdContent = exportConversationToMarkdown(slicedModelOnly, {
    includeThoughts: false,
    includeGrounding: true,
    includeSettings: false,
  });
  assert.ok(mdContent.includes("## 第 2 轮") && mdContent.includes("## 第 3 轮"), "仅 AI 回复导出 Markdown 时仍须保留轮次二级标题");
  assert.ok(!mdContent.includes("第 1 轮"));

  // 静态门禁：头卡与顶栏滚动互斥接力（同屏严禁出现两个导出按钮）+ 挑轮弹窗禁用裸 checkbox
  const headerVue = fs.readFileSync(path.join(ROOT, "src/components/AppHeader.vue"), "utf8");
  const readerHeaderVue = fs.readFileSync(path.join(ROOT, "src/components/reader/ReaderHeaderCard.vue"), "utf8");
  const selectiveVue = fs.readFileSync(path.join(ROOT, "src/components/reader/SelectiveExportDialog.vue"), "utf8");
  assert.ok(
    headerVue.includes("readerState.titleVisible && readerExport.canExport.value") &&
      readerHeaderVue.includes("!readerExport.headerScrolledOut.value"),
    "AppHeader.vue 与 ReaderHeaderCard.vue 必须基于头卡滚出状态互斥挂载 ReaderExportMenu，确保任意滚动位置全局仅存在 1 个导出触发器",
  );
  assert.ok(
    !selectiveVue.includes("UiCheckbox") && !selectiveVue.includes('type="checkbox"'),
    "SelectiveExportDialog.vue 挑轮列表严禁使用成排复选框，须通过 UiCard selectable 描边选态表达",
  );
});
