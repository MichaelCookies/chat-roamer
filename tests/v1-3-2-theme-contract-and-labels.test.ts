import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  formatEffortDisplayName,
  formatModelDisplayName,
  formatServiceTierDisplayName,
  inferSelectionFromConversation,
  resolveLaunchModelParams,
  resolveModelDisplayBadges,
} from "../shared/model-selection";
import {
  THEME_COMPONENT_REGISTRY,
  ThemeComponentContractError,
  validateComponentRegistryTokens,
} from "../shared/theme-components";
import {
  ThemeContractError,
  validateCssVarReferences,
  validateThemeCapabilities,
  validateTier2TokenPayload,
} from "../shared/theme-contract";
import {
  compileSchemeAgainstStylePack,
  compileThemeCss,
  compileThemeTokenPayload,
  createStylePackTemplate,
  fluentWindowsBlueTheme,
  materializeDefaultSchemesForStylePack,
  resolveThemeCapabilityAttrs,
} from "../shared/theme";
import { compileDeclarativeThemePack } from "../shared/theme-schema";
import type { ConversationDetail, PluginModelCatalog } from "../shared/types";
import { executeCloseChoice } from "../shared/desktop-close";

const ROOT = process.cwd();

function buildRealPayload() {
  // 直接使用真实主题引擎编译产物，不做任何测试侧假值补齐
  const payload = compileThemeTokenPayload(fluentWindowsBlueTheme);
  return {
    shared: { ...payload.shared },
    light: { ...payload.light },
    dark: { ...payload.dark },
  };
}

test("主题包 Schema 负向拦截：禁止私塞 uiContract / cssVars / tokens / --ui-* 与非法能力参数", () => {
  const basePack = {
    schemaVersion: 1,
    kind: "style-pack",
    id: "wild-pack",
    name: "Wild Pack",
    colorSystem: "default",
    craft: {
      surfaceMaterial: "flat",
      controlChrome: "fluent",
    },
  };

  for (const badField of [
    { uiContract: { "--ui-btn-radius": "99px" } },
    { cssVars: { "--ui-flyout-bg": "#FF0000" } },
    { tokens: { primary: "#FF0000" } },
    { rawCss: "body { background: red; }" },
    { "--ui-btn-radius": "99px" },
  ]) {
    assert.throws(
      () => compileDeclarativeThemePack({ ...basePack, ...badField }),
      /禁止|未授权/,
      `应拦截越权字段：${JSON.stringify(badField)}`,
    );
  }

  for (const badCraft of [
    { controlChrome: "ios" },
    { surfaceMaterial: "acrylic-hack" },
    { borderWidth: 99 },
    { cardOpacity: 10 },
    { flyoutRadius: 120 },
  ]) {
    assert.throws(
      () =>
        compileDeclarativeThemePack({
          ...basePack,
          craft: { ...basePack.craft, ...badCraft },
        }),
      /仅允许|必须在/,
      `应拦截非法 craft 参数：${JSON.stringify(badCraft)}`,
    );
  }
});

test("极简零填色风格包正向契约派生：无需手写任何 --ui-* 即可通过引擎完整校验", () => {
  const compiled = compileDeclarativeThemePack({
    schemaVersion: 1,
    kind: "style-pack",
    id: "paper-minimal",
    name: "纸墨极简",
    colorSystem: "default",
    craft: {
      surfaceMaterial: "flat",
      controlChrome: "fluent",
      controlRadius: 2,
      flyoutRadius: 4,
      backdropBlur: 0,
      cardOpacity: 100,
    },
  });
  assert.ok(compiled.stylePack);
  const pkg = materializeDefaultSchemesForStylePack(compiled.stylePack!)[0];
  const attrs = resolveThemeCapabilityAttrs(pkg);
  assert.equal(attrs["data-surface-material"], "flat");
  assert.equal(attrs["data-control-chrome"], "fluent");

  const css = compileThemeCss(pkg);
  assert.ok(css.startsWith("@layer tokens{"));
  assert.ok(css.includes("--ui-flyout-backdrop:none;"));
  assert.ok(css.includes("--ui-card-bg-lowest:"));
  assert.ok(css.includes("--ui-card-hover-overlay-opacity:0;"));
  assert.ok(css.includes("--ui-segmented-item-radius:var(--m3-control-radius);"));

  // 对比 tonal/md3 风格包同样自动派生
  const tonalPack = createStylePackTemplate("tonal-test", {
    craft: { surfaceMaterial: "tonal", controlChrome: "md3", focusRingStyle: "md3-outline" },
  });
  const tonalTheme = compileSchemeAgainstStylePack(
    {
      id: "tonal-blue",
      name: "Tonal Blue",
      description: "",
      targetStyle: "tonal-test",
      family: "blue",
      seed: "#3B66F5",
    },
    tonalPack,
  );
  const tonalCss = compileThemeCss(tonalTheme);
  assert.ok(tonalCss.includes("--ui-card-bg-lowest:var(--m3-surface-container-lowest);"));
  assert.ok(tonalCss.includes("--ui-card-hover-overlay-opacity:0.04;"));
  assert.ok(tonalCss.includes("--ui-menu-check-display:inline-flex;"));
});

test("主题引擎契约检查分发负向用例：真实编译链拦截 + 漏发/野生/自引用/注入值/非法能力位", () => {
  // 0. 真实 compileThemeCss 链路必须执行契约校验（删掉编译器内 validateTier2TokenPayload 调用会直接变红）
  const validRealPayload = buildRealPayload();
  assert.doesNotThrow(() => validateTier2TokenPayload(validRealPayload));

  const badColorTheme = {
    ...fluentWindowsBlueTheme,
    palette: {
      ...fluentWindowsBlueTheme.palette,
      dark: {
        ...fluentWindowsBlueTheme.palette.dark,
        primary: "url(https://evil.example/x.png)",
      },
    },
  };
  assert.throws(
    () => compileThemeCss(badColorTheme),
    (err: unknown) =>
      err instanceof ThemeContractError && err.code === "UNSAFE_TIER2_TOKEN_VALUE",
  );

  const emptyCraftTheme = {
    ...fluentWindowsBlueTheme,
    craft: {
      ...fluentWindowsBlueTheme.craft,
      light: {
        ...fluentWindowsBlueTheme.craft.light,
        menuSurface: "",
      },
    },
  };
  assert.throws(
    () => compileThemeCss(emptyCraftTheme),
    (err: unknown) =>
      err instanceof ThemeContractError && err.code === "UNSAFE_TIER2_TOKEN_VALUE",
  );

  const badCapTheme = {
    ...fluentWindowsBlueTheme,
    craft: {
      ...fluentWindowsBlueTheme.craft,
      controlChrome: "ios" as typeof fluentWindowsBlueTheme.craft.controlChrome,
    },
  };
  assert.throws(
    () => compileThemeCss(badCapTheme),
    (err: unknown) =>
      err instanceof ThemeContractError && err.code === "INVALID_CAPABILITY_FLAG",
  );

  // 1. 漏发契约令牌
  const missingPayload = buildRealPayload();
  delete missingPayload.shared["--ui-flyout-padding"];
  assert.throws(
    () => validateTier2TokenPayload(missingPayload),
    (err: unknown) => err instanceof ThemeContractError && err.code === "MISSING_TIER2_TOKEN",
  );

  // 2. 混入未登记的野生令牌
  const extraPayload = buildRealPayload();
  extraPayload.light["--ui-wild-hack"] = "#FF00FF";
  assert.throws(
    () => validateTier2TokenPayload(extraPayload),
    (err: unknown) => err instanceof ThemeContractError && err.code === "UNDECLARED_TIER2_TOKEN",
  );

  // 3. 自引用循环与引用未注册变量
  const selfRefPayload = buildRealPayload();
  selfRefPayload.light["--ui-card-bg"] = "var(--ui-card-bg)";
  assert.throws(
    () => validateTier2TokenPayload(selfRefPayload),
    (err: unknown) =>
      err instanceof ThemeContractError && err.code === "UNSAFE_TIER2_TOKEN_VALUE",
  );

  const ghostRefPayload = buildRealPayload();
  ghostRefPayload.light["--ui-card-bg"] = "var(--ui-ghost)";
  assert.throws(
    () => validateTier2TokenPayload(ghostRefPayload),
    (err: unknown) =>
      err instanceof ThemeContractError && err.code === "UNDECLARED_TIER2_TOKEN",
  );

  // 4. 空值、undefined、NaN、url()、分号/花括号注入
  for (const unsafeValue of [
    "",
    "   ",
    "undefined",
    "NaNpx",
    "url(https://evil.example/x.png)",
    "red; background: blue",
    "red } body { color: black",
    "<script>alert(1)</script>",
  ]) {
    const badValPayload = buildRealPayload();
    badValPayload.dark["--ui-dialog-bg"] = unsafeValue;
    assert.throws(
      () => validateTier2TokenPayload(badValPayload),
      (err: unknown) =>
        err instanceof ThemeContractError && err.code === "UNSAFE_TIER2_TOKEN_VALUE",
      `应拦截不安全令牌值：${JSON.stringify(unsafeValue)}`,
    );
  }

  // 5. 非法或缺失能力标志位
  const validAttrs = resolveThemeCapabilityAttrs(fluentWindowsBlueTheme);
  assert.doesNotThrow(() => validateThemeCapabilities(validAttrs));
  assert.throws(
    () => validateThemeCapabilities({ ...validAttrs, "data-control-chrome": "ios" }),
    (err: unknown) => err instanceof ThemeContractError && err.code === "INVALID_CAPABILITY_FLAG",
  );
  const missingAttr = { ...validAttrs } as Record<string, string>;
  delete missingAttr["data-dialog-layout"];
  assert.throws(
    () => validateThemeCapabilities(missingAttr),
    (err: unknown) => err instanceof ThemeContractError && err.code === "INVALID_CAPABILITY_FLAG",
  );

  // 6. 组件注册表声明未注册的 uiContractVars
  assert.doesNotThrow(() => validateComponentRegistryTokens(THEME_COMPONENT_REGISTRY));
  assert.throws(
    () =>
      validateComponentRegistryTokens({
        wild: {
          id: "wild",
          vueComponentName: "UiWild",
          category: "surface",
          slots: ["root"],
          variants: {},
          tokens: [],
          uiContractVars: ["--ui-nonexistent-slot"],
        },
      }),
    (err: unknown) =>
      err instanceof ThemeComponentContractError && err.code === "UNKNOWN_THEME_TOKEN",
  );
});

test("编译期 CSS / Vue 令牌门禁负向用例：拒绝未注册 var(--*)（含大小写/下划线）与静态/内联重声明 --ui-*", () => {
  for (const badRef of ["var(--ui-nonexistent-slot)", "var(--ui-Ghost)", "var(--ui_ghost)"]) {
    assert.throws(
      () => validateCssVarReferences("src/styles/wild.css", `.wild { color: ${badRef}; }`),
      (err: unknown) => err instanceof ThemeContractError && err.code === "UNDECLARED_TIER2_TOKEN",
      `应拦截未注册变量：${badRef}`,
    );
  }

  assert.throws(
    () =>
      validateCssVarReferences(
        "src/components/Wild.vue",
        '<template><div style="color: var(--my-hack-var)">x</div></template>',
      ),
    (err: unknown) => err instanceof ThemeContractError && err.code === "UNDECLARED_TIER2_TOKEN",
  );

  assert.throws(
    () =>
      validateCssVarReferences(
        "src/styles/base.css",
        "@layer base { html { --ui-flyout-bg: red; } }",
      ),
    (err: unknown) =>
      err instanceof ThemeContractError && err.code === "FORBIDDEN_CSS_CONTRACT_REDECLARATION",
  );

  assert.throws(
    () =>
      validateCssVarReferences(
        "src/components/Wild.vue",
        "<template><div /></template><style>.x { --ui-btn-radius: 99px; }</style>",
      ),
    (err: unknown) =>
      err instanceof ThemeContractError && err.code === "FORBIDDEN_CSS_CONTRACT_REDECLARATION",
  );

  assert.throws(
    () =>
      validateCssVarReferences(
        "src/components/Wild.vue",
        '<template><div style="--ui-card-bg: red">x</div></template>',
      ),
    (err: unknown) =>
      err instanceof ThemeContractError && err.code === "FORBIDDEN_CSS_CONTRACT_REDECLARATION",
  );
});

test("全局模型标签状态机：友好别名态与原始标识态双向输出及去重防复读", () => {
  const agyCatalog: PluginModelCatalog = {
    source: "antigravity",
    sourceMethod: "cli_live",
    updatedAt: new Date().toISOString(),
    defaultModel: "orchestrator",
    models: [
      {
        id: "orchestrator",
        name: "Orchestrator",
        shortName: "Orchestrator",
        plannerOptions: [
          {
            value: "gemini-pro-orchestrator-neon",
            label: "4 Neon",
            model: "gemini-pro-orchestrator-neon",
          },
        ],
      },
      {
        id: "gemini-4-neon",
        name: "4 Neon",
        shortName: "4 Neon",
        defaultEffort: "high",
        supportedEfforts: [
          { value: "low", label: "低" },
          { value: "medium", label: "中" },
          { value: "high", label: "高" },
          { value: "xhigh", label: "极高" },
        ],
      },
    ],
    modelAliases: {
      "gemini-4-neon": { name: "4 Neon", shortName: "4 Neon" },
      "claude-sonnet-4-6": { name: "Claude Sonnet 4.6", shortName: "Sonnet 4.6" },
    },
    effortOptions: [
      { value: "low", label: "低" },
      { value: "medium", label: "中" },
      { value: "high", label: "高" },
      { value: "xhigh", label: "极高" },
      { value: "max", label: "极致" },
    ],
  };

  const codexCatalog: PluginModelCatalog = {
    source: "codex",
    sourceMethod: "builtin",
    updatedAt: new Date().toISOString(),
    defaultModel: "gpt-5.4",
    models: [
      {
        id: "gpt-5.4",
        name: "5.4",
        shortName: "5.4",
        supportedEfforts: [{ value: "high", label: "高" }],
      },
    ],
    serviceTiers: [{ value: "priority", label: "极速" }],
  };

  // 1. 复合模型 ID 自动拆解（友好态拆出 4 Neon + 极高；原始态保留完整串且不重复输出 xhigh）
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "gemini-4-neon-xhigh",
      rawEffort: "xhigh",
      sourceId: "antigravity",
      catalog: agyCatalog,
      showRaw: false,
    }),
    { modelLabel: "4 Neon", effortLabel: "极高", tierLabel: "" },
  );
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "gemini-4-neon-xhigh",
      rawEffort: "xhigh",
      sourceId: "antigravity",
      catalog: agyCatalog,
      showRaw: true,
    }),
    { modelLabel: "gemini-4-neon-xhigh", effortLabel: "", tierLabel: "" },
  );

  // 2. Planner 模型
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "gemini-pro-orchestrator-neon",
      sourceId: "antigravity",
      catalog: agyCatalog,
      showRaw: false,
    }),
    { modelLabel: "Orchestrator (4 Neon)", effortLabel: "", tierLabel: "" },
  );
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "gemini-pro-orchestrator-neon",
      sourceId: "antigravity",
      catalog: agyCatalog,
      showRaw: true,
    }),
    { modelLabel: "gemini-pro-orchestrator-neon", effortLabel: "", tierLabel: "" },
  );

  // 3. 未登记新复合模型 ID 兜底拆解
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "gemini-helium-high",
      sourceId: "antigravity",
      catalog: agyCatalog,
      showRaw: false,
    }),
    { modelLabel: "Gemini Helium", effortLabel: "高", tierLabel: "" },
  );

  // 4. 分离字段模型 + 强度 + 速度档位
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "gpt-5.4",
      rawEffort: "high",
      rawServiceTier: "priority",
      sourceId: "codex",
      catalog: codexCatalog,
      showRaw: false,
    }),
    { modelLabel: "5.4", effortLabel: "高", tierLabel: "极速" },
  );
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "gpt-5.4",
      rawEffort: "high",
      rawServiceTier: "priority",
      sourceId: "codex",
      catalog: codexCatalog,
      showRaw: true,
    }),
    { modelLabel: "gpt-5.4", effortLabel: "high", tierLabel: "priority" },
  );

  // 5. 带日期后缀模型与静态归档模型
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "claude-sonnet-4-6-20250929",
      rawEffort: "max",
      sourceId: "antigravity",
      catalog: agyCatalog,
      showRaw: false,
    }),
    { modelLabel: "Sonnet 4.6", effortLabel: "极致", tierLabel: "" },
  );
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "models/gemini-2.5-pro",
      sourceId: "aistudio",
      catalog: null,
      showRaw: false,
    }),
    { modelLabel: "Gemini 2.5 Pro", effortLabel: "", tierLabel: "" },
  );
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "models/gemini-2.5-pro",
      sourceId: "aistudio",
      catalog: null,
      showRaw: true,
    }),
    { modelLabel: "models/gemini-2.5-pro", effortLabel: "", tierLabel: "" },
  );

  // 6. 合成占位值过滤
  for (const placeholder of ["MODEL_PLACEHOLDER_M18", "<synthetic>", "antigravity"]) {
    assert.equal(
      resolveModelDisplayBadges({
        rawModel: placeholder,
        sourceId: "antigravity",
        catalog: agyCatalog,
        showRaw: false,
      }).modelLabel,
      "",
    );
  }

  // 7. 复合模型 ID 与独立强度冲突时，展示/推断/启动保持一致优先级；[1m] 与脏目录条目正确渲染
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "gemini-4-neon-xhigh",
      rawEffort: "high",
      sourceId: "antigravity",
      catalog: agyCatalog,
      showRaw: false,
    }),
    { modelLabel: "4 Neon", effortLabel: "极高", tierLabel: "" },
  );

  const claudeCatalog: PluginModelCatalog = {
    source: "claude",
    sourceMethod: "builtin",
    updatedAt: new Date().toISOString(),
    defaultModel: "sonnet",
    models: [
      { id: "claude-opus-4-6", name: "Claude Opus 4.6", shortName: "Opus 4.6" },
      // 模拟历史脏缓存（name === id）
      { id: "claude-opus-5-5", name: "claude-opus-5-5", shortName: "claude-opus-5-5" },
    ],
  };
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "claude-opus-4-6[1m]",
      sourceId: "claude",
      catalog: claudeCatalog,
      showRaw: false,
    }),
    { modelLabel: "Opus 4.6 (1M)", effortLabel: "", tierLabel: "" },
  );
  assert.deepEqual(
    resolveModelDisplayBadges({
      rawModel: "claude-opus-4-6[1m]",
      sourceId: "claude",
      catalog: claudeCatalog,
      showRaw: true,
    }),
    { modelLabel: "claude-opus-4-6[1m]", effortLabel: "", tierLabel: "" },
  );
  assert.equal(formatModelDisplayName("claude-opus-5-5", claudeCatalog).name, "Claude Opus 5.5");

  // 8. 历史对话模型推断与启动参数契约：无模型时不伪造 targetModel；未知模型与无强度模型不乱补强度
  const baseDetail: ConversationDetail = {
    source: "codex",
    id: "conv-empty-model",
    filename: "conv-empty-model.jsonl",
    title: "无模型记录",
    model: "",
    modelLabel: "Codex",
    updatedAt: new Date().toISOString(),
    sizeBytes: 128,
    preview: "hi",
    hasSystemInstruction: false,
    searchEnabled: false,
    environmentInfo: [],
    systemInstruction: "",
    citations: [],
    pendingInputs: [],
    messages: [{ id: "m1", role: "user", turnNumber: 1, text: "hi" }],
    stats: {
      turnCount: 1,
      userMessageCount: 1,
      modelMessageCount: 0,
      thoughtCount: 0,
      groundingCount: 0,
      attachmentCount: 0,
      userTokens: 0,
      modelTokens: 0,
      thoughtTokens: 0,
      totalTokens: 0,
      charCount: 2,
    },
    meta: { starred: false, tags: [], note: "" },
  };
  const emptyInferred = inferSelectionFromConversation(baseDetail, codexCatalog);
  assert.deepEqual(emptyInferred, { modelId: "", planner: "", effort: "", serviceTier: "" });
  assert.deepEqual(
    resolveLaunchModelParams({
      catalog: codexCatalog,
      selectedModelId: emptyInferred.modelId,
      selectedPlanner: emptyInferred.planner,
      selectedEffort: emptyInferred.effort,
      selectedServiceTier: emptyInferred.serviceTier,
      allowCatalogDefault: false,
    }),
    {},
  );
  assert.deepEqual(
    resolveLaunchModelParams({
      catalog: codexCatalog,
      selectedModelId: "",
      selectedPlanner: "",
      selectedEffort: "",
      selectedServiceTier: "",
      allowCatalogDefault: true,
    }),
    { targetModel: "gpt-5.4", targetEffort: "high" },
  );

  const conflictInferred = inferSelectionFromConversation(
    { ...baseDetail, source: "antigravity", model: "gemini-4-neon-xhigh", reasoningEffort: "high" },
    agyCatalog,
  );
  assert.deepEqual(conflictInferred, {
    modelId: "gemini-4-neon",
    planner: "",
    effort: "xhigh",
    serviceTier: "",
  });

  const liveCatalogWithPlain: PluginModelCatalog = {
    ...agyCatalog,
    models: [
      ...agyCatalog.models,
      { id: "plain-model", name: "Plain Model", shortName: "Plain Model" },
    ],
  };
  assert.deepEqual(
    resolveLaunchModelParams({
      catalog: liveCatalogWithPlain,
      selectedModelId: "plain-model",
      selectedPlanner: "",
      selectedEffort: "",
      selectedServiceTier: "",
      allowCatalogDefault: false,
    }),
    { targetModel: "plain-model" },
  );
  const unknownMaxInferred = inferSelectionFromConversation(
    { ...baseDetail, source: "antigravity", model: "gemini-4-neon-max" },
    liveCatalogWithPlain,
  );
  assert.deepEqual(unknownMaxInferred, {
    modelId: "gemini-4-neon-max",
    planner: "",
    effort: "",
    serviceTier: "",
  });

  // 9. 确认消息/待发任务组件与设置页均接入响应式 showRawParams，且未硬编码固定关闭
  const msgVue = fs.readFileSync(path.join(ROOT, "src/components/ConversationMessage.vue"), "utf8");
  const tailVue = fs.readFileSync(
    path.join(ROOT, "src/components/reader/ReaderStreamTailTasks.vue"),
    "utf8",
  );
  const pickerVue = fs.readFileSync(
    path.join(ROOT, "src/components/collab/ModelConfigPicker.vue"),
    "utf8",
  );
  const composerVue = fs.readFileSync(
    path.join(ROOT, "src/components/reader/ReaderComposerPopover.vue"),
    "utf8",
  );
  assert.match(msgVue, /showRaw:\s*showRawParams\.value/, "ConversationMessage 必须消费响应式 showRawParams.value");
  assert.match(tailVue, /showRaw:\s*showRawParams\.value/, "ReaderStreamTailTasks 必须消费响应式 showRawParams.value");
  assert.match(pickerVue, /allowCatalogDefault:\s*props\.allowDefaultFallback/, "ModelConfigPicker 须将 allowDefaultFallback 透传至 resolveLaunchModelParams");
  assert.match(composerVue, /:allow-default-fallback="false"/, "ReaderComposerPopover 续跑场景须禁用默认模型兜底");

  // 辅助导出断言
  assert.equal(formatModelDisplayName("gemini-4-neon-xhigh", agyCatalog).shortName, "4 Neon");
  assert.equal(formatEffortDisplayName("xhigh", null), "极高");
  assert.equal(formatServiceTierDisplayName("priority", null), "极速");
});

test("托盘唤醒残影修复行为序列与设置页主开关接线验证", async () => {
  // 真实执行 executeCloseChoice 校验托盘分支严格先关弹窗 -> 等 DOM 更新 -> 等干净帧 -> 再通知主进程
  const traySteps: string[] = [];
  await executeCloseChoice(
    { action: "tray", remember: false },
    {
      closeDialog: () => traySteps.push("closeDialog"),
      afterDomUpdate: async () => {
        traySteps.push("afterDomUpdate");
      },
      waitCleanPaint: async () => {
        traySteps.push("waitCleanPaint");
      },
      resolveClosePrompt: async () => {
        traySteps.push("resolveClosePrompt");
      },
    },
  );
  assert.deepEqual(traySteps, [
    "closeDialog",
    "afterDomUpdate",
    "waitCleanPaint",
    "resolveClosePrompt",
  ]);

  const quitSteps: string[] = [];
  await executeCloseChoice(
    { action: "quit", remember: true },
    {
      closeDialog: () => quitSteps.push("closeDialog"),
      afterDomUpdate: async () => {
        quitSteps.push("afterDomUpdate");
      },
      waitCleanPaint: async () => {
        quitSteps.push("waitCleanPaint");
      },
      resolveClosePrompt: async () => {
        quitSteps.push("resolveClosePrompt");
      },
    },
  );
  assert.deepEqual(quitSteps, ["closeDialog", "resolveClosePrompt"]);

  const uiDialog = fs.readFileSync(path.join(ROOT, "src/components/ui/UiDialog.vue"), "utf8");
  const closePrompt = fs.readFileSync(path.join(ROOT, "src/components/ClosePromptDialog.vue"), "utf8");
  const appVue = fs.readFileSync(path.join(ROOT, "src/App.vue"), "utf8");
  const componentsCss = fs.readFileSync(path.join(ROOT, "src/styles/components.css"), "utf8");
  const appearanceVue = fs.readFileSync(path.join(ROOT, "src/components/AppearanceDialog.vue"), "utf8");

  assert.ok(componentsCss.includes(".md3e-dialog.is-instant-close"), "components.css 须定义 .md3e-dialog.is-instant-close");
  assert.ok(uiDialog.includes("closeImmediately"), "UiDialog 须暴露 closeImmediately()");
  assert.ok(closePrompt.includes("closeImmediately()"), "ClosePromptDialog 须在托盘/退出分支即时关闭弹窗");
  assert.match(appVue, /await\s+executeCloseChoice\([\s\S]*waitCleanPaint:\s*\(\)\s*=>\s*waitForCleanPaint\(\)/, "App.vue 须通过 executeCloseChoice 挂载 waitForCleanPaint");

  const mdIdx = appearanceVue.indexOf("渲染本人消息 Markdown");
  const rawIdx = appearanceVue.indexOf("显示原始模型名");
  assert.ok(mdIdx > 0 && rawIdx > mdIdx, "AppearanceDialog 须在「渲染本人消息 Markdown」开关之后提供「显示原始模型名」主开关");
});

test("UiAlert 三层契约令牌正向派生与负向破坏拦截（缺键、NaN/undefined 脏值、注入字符与静态 CSS 私自重声明均抛错）", () => {
  const payload = buildRealPayload();
  for (const mode of ["light", "dark"] as const) {
    for (const key of [
      "--ui-alert-info-bg",
      "--ui-alert-info-color",
      "--ui-alert-info-border-color",
      "--ui-alert-info-icon-color",
      "--ui-alert-warning-bg",
      "--ui-alert-warning-color",
      "--ui-alert-warning-border-color",
      "--ui-alert-warning-icon-color",
      "--ui-alert-error-bg",
      "--ui-alert-error-color",
      "--ui-alert-error-border-color",
      "--ui-alert-error-icon-color",
    ]) {
      assert.ok(payload[mode][key], `${mode} 模式须派生 ${key}`);
    }
  }
  assert.ok(payload.shared["--ui-alert-close-radius"], "shared 须派生 --ui-alert-close-radius");
  validateTier2TokenPayload(payload);

  // 负向破坏 1：删掉任一 --ui-alert-* 契约键必须立即触发 MISSING_TIER2_TOKEN
  const missingPayload = buildRealPayload();
  delete missingPayload.light["--ui-alert-warning-bg"];
  assert.throws(
    () => validateTier2TokenPayload(missingPayload),
    (err: unknown) => err instanceof ThemeContractError && err.code === "MISSING_TIER2_TOKEN",
  );

  // 负向破坏 2：拼接出 NaNpx / undefined / CSS 注入字符必须立即触发 UNSAFE_TIER2_TOKEN_VALUE
  for (const badVal of ["NaNpx", "color-mix(in srgb, undefined 12%, transparent)", "red; } body { display: none"]) {
    const polluted = buildRealPayload();
    polluted.dark["--ui-alert-warning-bg"] = badVal;
    assert.throws(
      () => validateTier2TokenPayload(polluted),
      (err: unknown) => err instanceof ThemeContractError && err.code === "UNSAFE_TIER2_TOKEN_VALUE",
    );
  }

  // 负向破坏 3：静态样式表私自重声明 --ui-alert-warning-bg 必须触发 FORBIDDEN_CSS_CONTRACT_REDECLARATION
  assert.throws(
    () =>
      validateCssVarReferences(
        "src/styles/components.css",
        ".md3e-alert--warning { --ui-alert-warning-bg: #fff3cd; background: var(--ui-alert-warning-bg); }",
      ),
    (err: unknown) =>
      err instanceof ThemeContractError && err.code === "FORBIDDEN_CSS_CONTRACT_REDECLARATION",
  );
});
