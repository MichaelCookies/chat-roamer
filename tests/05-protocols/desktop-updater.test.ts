import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { AppUpdater } from "electron-updater";
import {
  createDesktopUpdaterController,
  stripReleaseNotesHtml,
} from "../../desktop/updater";
import {
  createActiveTaskConfirmCoordinator,
  formatActiveTaskConfirmFallback,
  mergeDesktopPrefsPatch,
  normalizeDesktopPrefsRecord,
} from "../../desktop/roamer-protocol.mjs";
import { describeActiveTaskConfirm } from "../../shared/desktop-close";
import {
  buildElectronBuilderConfig,
  validateProductConfig,
} from "../../scripts/product-config.mjs";
import { verifyReleaseArtifacts } from "../../scripts/verify-release-artifacts.mjs";
import {
  compareSemver,
  formatBytesCompact,
  formatCheckedAtLabel,
  isMissingManifestError,
  isNewerSemver,
  isPrereleaseVersion,
  resolveReleaseChannelForVersion,
  sanitizeUpdateErrorMessage,
  type AppUpdateState,
} from "../../shared/updater";
import {
  getPrivacyPolicySections,
  getVisibleOpenSourceNotices,
  renderPrivacyMarkdown,
  type OpenSourceNoticesManifest,
} from "../../shared/compliance";
import thirdPartyNoticesJson from "../../shared/third-party-notices.json";
import { listBuiltinReleaseHistory } from "../../shared/release-notes";
import {
  FLUENT_ICON_PATHS,
  MD3_ICON_PATHS,
  resolveIconPath,
  type IconName,
} from "../../src/icons";

const ROOT = process.cwd();

const BASE_PRODUCT = {
  appId: "com.michaelcookies.chatroamer",
  packageName: "chat-roamer",
  productName: "会话漫游机",
  englishName: "ChatRoamer",
  artifactPrefix: "ChatRoamer",
  dataFolderName: "ChatRoamer",
  description: "本地多源 AI 会话记忆库与跨助手漫游协作桌面端",
  author: "Michael Cookies",
  copyrightYear: "2026",
  version: "1.3.6",
  repositoryUrl: "https://github.com/MichaelCookies/chat-roamer",
};

class MockElectronUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  allowDowngrade = true;
  allowPrerelease = false;
  disableWebInstaller = false;
  private _channel: string | null = null;
  get channel(): string | null {
    return this._channel;
  }
  set channel(value: string | null) {
    this._channel = value;
    // 复现真实 electron-updater AppUpdater.prototype.channel setter 隐式改写 allowDowngrade = true 的副作用
    this.allowDowngrade = true;
  }
  logger: unknown = null;
  feedConfigs: Array<Record<string, unknown>> = [];
  checkCalls = 0;
  downloadCalls = 0;
  quitAndInstallCalls: Array<[boolean | undefined, boolean | undefined]> = [];
  nextCheckHandler: (() => Promise<void>) | null = null;
  nextDownloadHandler: (() => Promise<void>) | null = null;

  setFeedURL(cfg: Record<string, unknown>) {
    this.feedConfigs.push(cfg);
  }

  async checkForUpdates() {
    this.checkCalls += 1;
    this.emit("checking-for-update");
    if (this.nextCheckHandler) {
      await this.nextCheckHandler();
    }
    return null;
  }

  async downloadUpdate() {
    this.downloadCalls += 1;
    if (this.nextDownloadHandler) {
      await this.nextDownloadHandler();
    }
    return [];
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean) {
    this.quitAndInstallCalls.push([isSilent, isForceRunAfter]);
  }
}

test("更新错误文案脱敏：绝不泄露底层网络码、堆栈或原始 URL", () => {
  const rawCases = [
    new Error("net::ERR_CONNECTION_TIMED_OUT at https://github.com/MichaelCookies/chat-roamer/releases.atom"),
    Object.assign(new Error("getaddrinfo ENOTFOUND github.com"), { code: "ENOTFOUND" }),
    new Error("sha512 checksum mismatch for ChatRoamer-Setup-1.3.6.exe"),
    new Error("Cannot find latest.yml (404 Not Found)"),
    Object.assign(new Error("EACCES: permission denied, open C:\\Program Files\\ChatRoamer"), { code: "EACCES" }),
    new Error("Unexpected internal stack trace at foo.js:12:3"),
  ];

  for (const err of rawCases) {
    const safe = sanitizeUpdateErrorMessage(err);
    assert.ok(safe.length > 0);
    assert.ok(!/ERR_[A-Z_]+/.test(safe), `泄露了底层 ERR_ 码：${safe}`);
    assert.ok(!/ENOTFOUND|EACCES|ECONN|sha512|https?:\/\/|404|stack/i.test(safe), `泄露了底层技术细节：${safe}`);
  }

  assert.match(
    sanitizeUpdateErrorMessage(new Error("net::ERR_CONNECTION_TIMED_OUT")),
    /网络|代理/,
  );
  assert.match(
    sanitizeUpdateErrorMessage(new Error("sha512 integrity check failed")),
    /校验/,
  );
  assert.match(
    sanitizeUpdateErrorMessage(new Error("404 channel_file_not_found")),
    /更新包暂不可用/,
  );
  assert.equal(isMissingManifestError(new Error("Cannot find latest.yml in the latest release artifacts (404)")), true);
  assert.equal(isMissingManifestError(new Error("net::ERR_CONNECTION_TIMED_OUT")), false);
});

test("版本通道判断、字节与检查时间格式化准确", () => {
  assert.equal(isPrereleaseVersion("1.3.6-beta.1"), true);
  assert.equal(isPrereleaseVersion("1.3.6"), false);
  assert.equal(resolveReleaseChannelForVersion("1.3.6-beta.2"), "beta");
  assert.equal(resolveReleaseChannelForVersion("1.3.6"), "latest");
  assert.equal(formatBytesCompact(0), "0 B");
  assert.equal(formatBytesCompact(1536), "1.5 KB");
  assert.equal(formatBytesCompact(6.1 * 1024 * 1024), "6.1 MB");

  const now = new Date(2026, 11, 22, 15, 30, 0);
  const todayIso = new Date(2026, 11, 22, 9, 5, 0).toISOString();
  const yesterdayIso = new Date(2026, 11, 21, 22, 18, 0).toISOString();
  assert.equal(formatCheckedAtLabel(todayIso, now), "今天 09:05");
  assert.equal(formatCheckedAtLabel(yesterdayIso, now), "昨天 22:18");
  assert.equal(formatCheckedAtLabel(null, now), "");

  const history = listBuiltinReleaseHistory("会话漫游机");
  assert.ok(history.length > 0, "内置更新历史记录不应为空");
});

interface BuilderConfigShape {
  publish?: unknown[];
  win: Record<string, unknown>;
  files: Array<string | { from: string; to: string; filter?: string[] }>;
  asarUnpack: string[];
}

function asBuilderConfig(raw: Record<string, unknown>): BuilderConfigShape {
  return raw as unknown as BuilderConfigShape;
}

test("构建期产品配置校验：支持 github/generic、Buildroot 裁剪剥离及负向拦截", () => {
  // 1. GitHub 正式版与预览版通道
  const ghStable = validateProductConfig({
    ...BASE_PRODUCT,
    version: "1.3.6",
    update: { provider: "github", owner: "MichaelCookies", repo: "chat-roamer", allowPrereleaseChannel: true },
  });
  const ghStableBuilder = asBuilderConfig(buildElectronBuilderConfig(ghStable));
  assert.deepEqual(ghStableBuilder.publish, [
    {
      provider: "github",
      owner: "MichaelCookies",
      repo: "chat-roamer",
      releaseType: "release",
      channel: "latest",
    },
  ]);
  assert.equal(ghStableBuilder.win.verifyUpdateCodeSignature, false);
  assert.ok(ghStableBuilder.asarUnpack.includes("dist/desktop/**/*"));

  const ghBeta = validateProductConfig({
    ...BASE_PRODUCT,
    version: "1.3.6-beta.1",
    update: { provider: "github", owner: "MichaelCookies", repo: "chat-roamer" },
  });
  const ghBetaBuilder = asBuilderConfig(buildElectronBuilderConfig(ghBeta));
  assert.deepEqual(ghBetaBuilder.publish, [
    {
      provider: "github",
      owner: "MichaelCookies",
      repo: "chat-roamer",
      releaseType: "prerelease",
      channel: "beta",
    },
  ]);

  // 2. Generic 自建站更新源（未来私仓静态目录）
  const genericCfg = validateProductConfig({
    ...BASE_PRODUCT,
    version: "1.4.0",
    update: { provider: "generic", url: "https://maixiaokou.cn/updates/liaonima/" },
  });
  assert.equal(genericCfg.update?.provider, "generic");
  assert.equal(genericCfg.update?.url, "https://maixiaokou.cn/updates/liaonima");
  const genericBuilder = asBuilderConfig(buildElectronBuilderConfig(genericCfg));
  assert.deepEqual(genericBuilder.publish, [
    {
      provider: "generic",
      url: "https://maixiaokou.cn/updates/liaonima",
      channel: "latest",
    },
  ]);

  // 3. Buildroot 风格编译期彻底剥离：update 缺失或为 null 时不包含任何 publish / updater 文件
  for (const strippedInput of [
    { ...BASE_PRODUCT },
    { ...BASE_PRODUCT, update: null },
  ]) {
    const stripped = validateProductConfig(strippedInput);
    assert.equal(stripped.update, undefined);
    const builder = asBuilderConfig(buildElectronBuilderConfig(stripped));
    assert.equal("publish" in builder, false);
    assert.equal("verifyUpdateCodeSignature" in builder.win, false);
    assert.equal(
      builder.files.some((entry) => typeof entry === "object" && entry.to === "dist/desktop"),
      false,
    );
    assert.equal(
      builder.asarUnpack.some((p) => p.includes("dist/desktop/")),
      false,
    );
  }

  // 4. 负向非法配置拦截
  const invalidConfigs = [
    { ...BASE_PRODUCT, update: { provider: "s3", bucket: "foo" } },
    { ...BASE_PRODUCT, update: { provider: "generic", url: "http://insecure.example.com/updates" } },
    { ...BASE_PRODUCT, update: { provider: "generic", url: "https://user:secret@example.com/updates" } },
    { ...BASE_PRODUCT, update: { provider: "github", owner: "", repo: "chat-roamer" } },
    { ...BASE_PRODUCT, update: { provider: "github", owner: "bad owner", repo: "chat-roamer" } },
  ];
  for (const bad of invalidConfigs) {
    assert.throws(() => validateProductConfig(bad));
  }
});

test("桌面偏好设置持久保存 receivePrerelease 且不破坏 closeBehaviorConfigured", () => {
  const initial = normalizeDesktopPrefsRecord({});
  assert.equal(initial.receivePrerelease, null);
  assert.equal(initial.closeBehaviorConfigured, false);

  const patched = mergeDesktopPrefsPatch(initial, { receivePrerelease: true });
  assert.equal(patched.receivePrerelease, true);
  assert.equal(patched.closeBehaviorConfigured, false);

  const turnedOff = mergeDesktopPrefsPatch(patched, { receivePrerelease: false });
  assert.equal(turnedOff.receivePrerelease, false);
  assert.equal(turnedOff.closeBehaviorConfigured, false);
});

test("桌面更新控制器：发现更新不自动下载、切换预览版立即重查、静默错误不打扰、重启前拦截取消", async () => {
  const mockUpdater = new MockElectronUpdater();
  let storedPref: boolean | null = false;
  let allowInstall = false;
  const states: AppUpdateState[] = [];

  const controller = createDesktopUpdaterController({
    updateConfig: {
      provider: "github",
      owner: "MichaelCookies",
      repo: "chat-roamer",
      allowPrereleaseChannel: true,
    },
    currentVersion: "1.3.5",
    isPackaged: true,
    getReceivePrereleasePref: () => storedPref,
    setReceivePrereleasePref: (value) => {
      storedPref = value;
    },
    onStateChange: (next) => {
      states.push(next);
    },
    beforeQuitAndInstall: async () => allowInstall,
    updater: mockUpdater as unknown as AppUpdater,
  });

  // 1. 启动静默检查失败不向 UI 抛 error 状态
  mockUpdater.nextCheckHandler = async () => {
    const err = new Error("net::ERR_CONNECTION_TIMED_OUT");
    mockUpdater.emit("error", err);
    throw err;
  };
  const silentRes = await controller.checkForUpdates({ silent: true });
  assert.equal(silentRes.ok, false);
  assert.equal(controller.getState().status, "idle");
  assert.equal(controller.getState().errorMessage, null);

  // 2. 手动检查失败展示脱敏中文错误
  const manualErrRes = await controller.checkForUpdates({ silent: false });
  assert.equal(manualErrRes.ok, false);
  assert.equal(controller.getState().status, "error");
  assert.ok(controller.getState().errorMessage && !/ERR_/.test(controller.getState().errorMessage!));

  // 3. 开启「获取预览版更新」：立即持久化、切到 beta 通道并立即发起新一轮检查，且发现新版本时不自动下载
  mockUpdater.nextCheckHandler = async () => {
    mockUpdater.emit("update-available", {
      version: "1.3.6-beta.1",
      releaseDate: "2026-12-22T08:00:00.000Z",
      releaseNotes: "<ul><li>支持增量自动更新</li><li>双图标集独立维护</li></ul>",
    });
  };
  const preRes = await controller.setReceivePrerelease(true);
  assert.equal(preRes.ok, true);
  assert.equal(storedPref, true);
  assert.equal(mockUpdater.allowPrerelease, true);
  assert.equal(mockUpdater.allowDowngrade, false);
  assert.equal(mockUpdater.channel, "beta");
  assert.equal(mockUpdater.downloadCalls, 0, "发现新版本后严禁自动下载");
  assert.equal(controller.getState().status, "available");
  assert.equal(controller.getState().availableVersion, "1.3.6-beta.1");
  assert.match(controller.getState().releaseSummary ?? "", /支持增量自动更新/);

  // 4. 用户点击下载 -> 进度回报 -> 下载完成
  mockUpdater.nextDownloadHandler = async () => {
    assert.equal(controller.getState().progressPercent, null);
    mockUpdater.emit("download-progress", { percent: 0, transferred: 512, total: 0 });
    assert.equal(controller.getState().progressPercent, null);
    assert.equal(controller.getState().transferredBytes, 512);
    mockUpdater.emit("download-progress", { percent: 0, transferred: 0, total: 6_100_000 });
    assert.equal(controller.getState().progressPercent, 0);
    mockUpdater.emit("download-progress", {
      percent: 62.4,
      transferred: 3_800_000,
      total: 6_100_000,
      bytesPerSecond: 1_200_000,
    });
    mockUpdater.emit("update-downloaded", {
      version: "1.3.6-beta.1",
      releaseDate: "2026-12-22T08:00:00.000Z",
    });
  };
  const dlRes = await controller.downloadUpdate();
  assert.equal(dlRes.ok, true);
  assert.equal(mockUpdater.downloadCalls, 1);
  assert.equal(controller.getState().status, "downloaded");
  assert.equal(controller.getState().progressPercent, 100);
  assert.ok(states.some((s) => s.status === "downloading" && s.progressPercent === 62));

  // 5. 点击「立即重启」：活跃任务取消时不退出，确认后调用静默安装+自动重启
  allowInstall = false;
  const cancelRes = await controller.installNow();
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.canceled, true);
  assert.equal(mockUpdater.quitAndInstallCalls.length, 0);
  assert.equal(controller.getState().status, "downloaded");

  allowInstall = true;
  const installRes = await controller.installNow();
  assert.equal(installRes.ok, true);
  assert.deepEqual(mockUpdater.quitAndInstallCalls, [[true, true]]);

  // 6. 关闭预览版开关：持久化为 false、切回 latest 且 allowDowngrade = false；若旧正式版尚无 latest.yml (404) 必须平静归为 not-available 而非 error
  mockUpdater.nextCheckHandler = async () => {
    const err = new Error("Cannot find latest.yml in the latest release artifacts (404 Not Found)");
    mockUpdater.emit("error", err);
    throw err;
  };
  const offRes = await controller.setReceivePrerelease(false);
  assert.equal(offRes.ok, true);
  assert.equal(storedPref, false);
  assert.equal(mockUpdater.allowPrerelease, false);
  assert.equal(mockUpdater.allowDowngrade, false);
  assert.equal(mockUpdater.channel, "latest");
  assert.equal(controller.getState().status, "not-available");
  assert.equal(controller.getState().errorMessage, null);
  assert.ok(controller.getState().lastCheckedAt);

  controller.dispose();
});

test("负向门禁：严禁预发布反向降级（如 v1.3.6-beta.4 -> v1.3.6-beta.3），且更新摘要自动剥离章节标题与安装包说明", async () => {
  // 1. SemVer 比较正负向断言（含 +build 元数据忽略与非法版本号拒绝）
  assert.equal(compareSemver("1.3.6-beta.3", "1.3.6-beta.4"), -1);
  assert.equal(isNewerSemver("1.3.6-beta.3", "1.3.6-beta.4"), false);
  assert.equal(isNewerSemver("1.3.6-beta.4", "1.3.6-beta.4+g8fabcec"), false);
  assert.equal(isNewerSemver("1.3.5", "1.3.6-beta.4"), false);
  assert.equal(isNewerSemver("1.3.6-beta.10", "1.3.6-beta.4"), true);
  assert.equal(isNewerSemver("1.3.6", "1.3.6-beta.4"), true);
  assert.equal(compareSemver("invalid-ver", "1.3.6"), null);
  assert.equal(isNewerSemver("invalid-ver", "1.3.6"), false);

  // 2. 真实复现本地已安装未推送远端的新包 1.3.6-beta.4，而远端最新预发布仍为 1.3.6-beta.3
  const mockUpdater = new MockElectronUpdater();
  const controller = createDesktopUpdaterController({
    updateConfig: {
      provider: "github",
      owner: "MichaelCookies",
      repo: "chat-roamer",
      allowPrereleaseChannel: true,
    },
    currentVersion: "1.3.6-beta.4",
    isPackaged: true,
    getReceivePrereleasePref: () => true,
    setReceivePrereleasePref: () => undefined,
    onStateChange: () => undefined,
    beforeQuitAndInstall: async () => false,
    updater: mockUpdater as unknown as AppUpdater,
  });

  mockUpdater.nextCheckHandler = async () => {
    // 断言 channel setter 触发后，allowDowngrade 仍被控制器锁回 false
    assert.equal(mockUpdater.channel, "beta");
    assert.equal(
      mockUpdater.allowDowngrade,
      false,
      "设置 channel 后必须显式将 allowDowngrade 锁回 false，防止 electron-updater 反向拉取旧预发布包",
    );
    // 即便上游异常推回旧版本 update-available 事件，控制器也必须二次拦截并归为 not-available
    mockUpdater.emit("update-available", {
      version: "1.3.6-beta.3",
      releaseDate: "2026-12-22T12:00:00.000Z",
      releaseNotes: "<p>旧版本说明</p>",
    });
  };
  const checkRes = await controller.checkForUpdates({ silent: false });
  assert.equal(checkRes.ok, true);
  assert.equal(controller.getState().status, "not-available");
  assert.equal(controller.getState().availableVersion, null);

  // 3. 关闭预览版通道时若远端推回旧正式版 1.3.5 或预发布版 1.3.6-beta.5，均不得误报可更新
  mockUpdater.nextCheckHandler = async () => {
    assert.equal(mockUpdater.channel, "latest");
    assert.equal(mockUpdater.allowDowngrade, false);
    mockUpdater.emit("update-available", {
      version: "1.3.6-beta.5",
      releaseDate: "2026-12-23T12:00:00.000Z",
    });
  };
  await controller.setReceivePrerelease(false);
  assert.equal(controller.getState().status, "not-available");
  assert.equal(controller.getState().availableVersion, null);
  controller.dispose();

  // 4. 更新弹窗摘要清洗：剥离「更新内容」空标题与尾部「安装包说明」下载引导块
  const sampleHtml = [
    "<p>全面重构本地 MCP 接入与协议兼容性。</p>",
    "<h2>更新内容</h2>",
    "<ul>",
    "<li><strong>【改进】自动重连桥接</strong>：启动时平滑升级旧版配置。</li>",
    "<li><strong>【修复】弹窗确认统一</strong>：消除堆叠穿透。</li>",
    "</ul>",
    "<h2>安装包说明</h2>",
    "<ul>",
    "<li><strong>直接下载并运行</strong>：ChatRoamer-Setup-1.3.6-beta.3.exe</li>",
    "<li>文件校验和：SHA256SUMS.txt</li>",
    "</ul>",
  ].join("\n");
  const stripped = stripReleaseNotesHtml(sampleHtml) ?? "";
  const lines = stripped.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  assert.ok(!lines.includes("更新内容"), `不应残留孤立的「更新内容」标题行：${stripped}`);
  assert.ok(!lines.includes("安装包说明"), `不应残留孤立的「安装包说明」标题行：${stripped}`);
  assert.ok(!/SHA256SUMS|Setup-1\.3\.6/i.test(stripped), `不应混入面向网页下载的安装包说明条目：${stripped}`);
  assert.ok(lines.some((l) => l.includes("【改进】自动重连桥接")));
  assert.ok(lines.some((l) => l.includes("【修复】弹窗确认统一")));
});

test("合规模块与界面守卫：行内 Spinner、零裸锚点、隐私条款与开源清单随更新器裁剪同步", () => {
  const updateVue = fs.readFileSync(path.join(ROOT, "src/components/UpdateDialog.vue"), "utf8");
  assert.ok(updateVue.includes("<UiSpinner v-if=\"isChecking\" inline />"), "UpdateDialog 必须使用 UiSpinner 的 inline 属性");
  assert.ok(!updateVue.includes('size="inline"'), "UpdateDialog 不得传入无效的 size=\"inline\" 导致大圈渲染");

  const aboutVue = fs.readFileSync(path.join(ROOT, "src/components/AboutDialog.vue"), "utf8");
  assert.ok(!/<a\b/i.test(aboutVue), "AboutDialog 禁止使用可拖拽裸 <a> 标签，外链须走 UiButton + launchExternalUri");
  assert.ok(!aboutVue.includes("本地只读解析"), "AboutDialog 不得保留已过时的「本地只读解析」静态行");

  const manifest = thirdPartyNoticesJson as OpenSourceNoticesManifest;
  assert.ok(manifest.items.length >= 12, "自动采集的第三方开源组件清单不应为空");
  const withUpdater = getVisibleOpenSourceNotices(manifest.items, { hasUpdater: true });
  const withoutUpdater = getVisibleOpenSourceNotices(manifest.items, { hasUpdater: false });
  assert.ok(withUpdater.some((item) => item.id === "electron-updater"));
  assert.ok(!withoutUpdater.some((item) => item.id === "electron-updater"), "裁剪更新器后开源清单须自动隐藏 electron-updater");
  assert.ok(withoutUpdater.some((item) => item.id === "fluentui-system-icons"));
  assert.ok(withoutUpdater.some((item) => item.id === "electron"));

  const privacyWithUpdater = getPrivacyPolicySections(BASE_PRODUCT, { hasUpdater: true });
  const privacyWithoutUpdater = getPrivacyPolicySections(BASE_PRODUCT, { hasUpdater: false });
  assert.equal(privacyWithUpdater.length, 6);
  assert.ok(privacyWithUpdater[3].points.some((p) => p.includes("更新托管服务")));
  assert.ok(!privacyWithoutUpdater[3].points.some((p) => p.includes("更新托管服务")), "裁剪更新器后隐私政策不应包含更新源联网条款");
  assert.ok(privacyWithUpdater[3].points.some((p) => p.includes("第三方 AI 助手调用")));

  const privacyMd = fs.readFileSync(path.join(ROOT, "PRIVACY.md"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(privacyMd.trim(), renderPrivacyMarkdown(BASE_PRODUCT, { hasUpdater: true }).trim());
  assert.ok(fs.existsSync(path.join(ROOT, "THIRD-PARTY-NOTICES.md")));
});

test("MD3E 与 Fluent / WinUI 3 双图标集物理分离且更新器图标各自完整维护", () => {
  const md3Src = fs.readFileSync(path.join(ROOT, "src/icons/md3.ts"), "utf8");
  const fluentSrc = fs.readFileSync(path.join(ROOT, "src/icons/fluent.ts"), "utf8");

  assert.ok(/from\s+["']@mdi\/js["']/.test(md3Src), "src/icons/md3.ts 须维护 @mdi/js 图标");
  assert.ok(!md3Src.includes("FLUENT_ICON_PATHS"), "src/icons/md3.ts 禁止混入 Fluent 图标");
  assert.ok(!/from\s+["']@mdi\/js["']/.test(fluentSrc), "src/icons/fluent.ts 禁止导入 @mdi/js 图标");

  const updaterIcons: IconName[] = [
    "update",
    "download",
    "megaphone",
    "history",
    "check-circle",
    "check-circle-filled",
    "alert",
    "chevron-down",
    "chevron-right",
    "chevron-left",
    "close",
    "external-link",
    "refresh",
  ];

  for (const name of updaterIcons) {
    assert.ok(MD3_ICON_PATHS[name], `MD3 图标表缺少 ${name}`);
    assert.ok(FLUENT_ICON_PATHS[name], `Fluent 图标表缺少 ${name}`);
    assert.notEqual(
      resolveIconPath(name, "fluent"),
      resolveIconPath(name, "md3"),
      `图标 "${name}" 在 Fluent 与 MD3E 体系下不得混用同一路径`,
    );
  }
});

test("CI 与本地仿真守卫：.gitattributes 锁定 LF，发布产物校验覆盖正负向门禁", () => {
  const gitattributes = fs.readFileSync(path.join(ROOT, ".gitattributes"), "utf8");
  assert.match(gitattributes, /^\*\s+text=auto\s+eol=lf/m, ".gitattributes 必须锁定文本文件为 LF");

  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
  assert.ok(workflow.includes("workflow_dispatch:"), "发布工作流须保留手动 workflow_dispatch 演练入口");
  assert.ok(workflow.includes("scripts/verify-release-artifacts.mjs"), "发布工作流须复用统一产物校验脚本");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-release-verify-"));
  try {
    const releaseDir = path.join(tmpRoot, "build", "default", "release");
    fs.mkdirSync(path.join(tmpRoot, "shared"), { recursive: true });
    fs.mkdirSync(releaseDir, { recursive: true });

    const ver = "1.3.6-beta.2";
    const exeName = `ChatRoamer-Setup-${ver}.exe`;
    fs.writeFileSync(path.join(tmpRoot, "package.json"), JSON.stringify({ version: ver }), "utf8");
    fs.writeFileSync(
      path.join(tmpRoot, "product.json"),
      JSON.stringify({ update: { provider: "github", owner: "MichaelCookies", repo: "chat-roamer" } }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmpRoot, "shared", "release-notes.json"),
      JSON.stringify({
        releases: {
          [ver]: {
            subtitle: "测试说明",
            items: [{ badge: "修复", title: "测试项", summary: "内容" }],
          },
        },
      }),
      "utf8",
    );

    const exePath = path.join(releaseDir, exeName);
    const blockmapPath = path.join(releaseDir, `${exeName}.blockmap`);
    const manifestPath = path.join(releaseDir, "beta.yml");
    fs.writeFileSync(exePath, Buffer.from("fake-nsis-binary-content"));
    fs.writeFileSync(blockmapPath, Buffer.from("fake-blockmap-content"));
    fs.writeFileSync(
      manifestPath,
      `version: ${ver}\npath: ${exeName}\nsha512: abcdef123456==\n`,
      "utf8",
    );

    // 1. 正向：启用更新器的预发布完整产物
    const ok = verifyReleaseArtifacts({ rootDir: tmpRoot, expectedTag: `v${ver}` });
    assert.equal(ok.version, ver);
    assert.equal(ok.isPrerelease, true);
    assert.equal(ok.manifestName, "beta.yml");
    assert.equal(ok.assets.length, 4);
    assert.ok(fs.existsSync(path.join(releaseDir, "SHA256SUMS.txt")));
    assert.ok(fs.existsSync(path.join(releaseDir, "RELEASE_NOTES.md")));

    // 2. 正向：Buildroot 关闭更新器时无需 .blockmap 与 .yml
    const stripped = verifyReleaseArtifacts({
      rootDir: tmpRoot,
      hasUpdater: false,
      expectedTag: `v${ver}`,
    });
    assert.equal(stripped.manifestName, null);
    assert.equal(stripped.assets.length, 2);

    // 3. 负向：Tag 与版本不一致
    assert.throws(() => verifyReleaseArtifacts({ rootDir: tmpRoot, expectedTag: "v1.3.7" }), /does not match/);

    // 4. 负向：beta.yml 内版本号篡改或缺失 sha512
    fs.writeFileSync(manifestPath, `version: 9.9.9\npath: ${exeName}\nsha512: abc==\n`, "utf8");
    assert.throws(() => verifyReleaseArtifacts({ rootDir: tmpRoot }), /version mismatch/);

    fs.writeFileSync(manifestPath, `version: ${ver}\npath: ${exeName}\n`, "utf8");
    assert.throws(() => verifyReleaseArtifacts({ rootDir: tmpRoot }), /missing sha512/);

    // 恢复 manifest，测试缺失 .blockmap
    fs.writeFileSync(manifestPath, `version: ${ver}\npath: ${exeName}\nsha512: abc==\n`, "utf8");
    fs.rmSync(blockmapPath);
    assert.throws(() => verifyReleaseArtifacts({ rootDir: tmpRoot }), /blockmap/);

    // 5. 负向：缺少对应版本的更新说明（严格模式下拦截）
    fs.writeFileSync(blockmapPath, Buffer.from("fake-blockmap-content"));
    fs.writeFileSync(path.join(tmpRoot, "shared", "release-notes.json"), JSON.stringify({ releases: {} }), "utf8");
    assert.throws(
      () => verifyReleaseArtifacts({ rootDir: tmpRoot, expectedTag: `v${ver}`, requireReleaseNotes: true }),
      /release-notes\.json/,
    );

    // 6. 负向：安装包缺失
    fs.rmSync(exePath);
    assert.throws(() => verifyReleaseArtifacts({ rootDir: tmpRoot, requireReleaseNotes: false }), /NSIS installer/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("活跃任务二次确认协调器与人话文案：支持托盘唤醒等待、拒绝错配请求与崩溃回收", async () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, "desktop/main.mjs"), "utf8");
  assert.ok(!mainSrc.includes("本地 CLI 续跑或新建"), "desktop/main.mjs 禁止保留内部术语黑话");
  assert.ok(mainSrc.includes("archive:active-task-confirm-requested"), "desktop/main.mjs 须优先通过 IPC 弹出应用内确认弹窗");

  for (const action of ["quit", "update", "restart", "switch-data-dir"] as const) {
    const copy = describeActiveTaskConfirm(action, 2);
    const fb = formatActiveTaskConfirmFallback(action, 2);
    assert.equal(copy.title, "仍有 2 个任务正在后台执行");
    assert.equal(fb.title, copy.title);
    for (const text of [copy.title, copy.description, copy.confirmLabel, copy.cancelLabel, fb.message]) {
      assert.ok(!/CLI|续跑|新建|·/.test(text), `活跃任务确认文案不得出现后端黑话或中点: ${text}`);
    }
  }

  const coordinator = createActiveTaskConfirmCoordinator();

  // 1. 无运行中任务时直接放行，不唤起窗口
  let woke = 0;
  const passZero = await coordinator.requestConfirm({
    action: "quit",
    runningTaskCount: 0,
    ensureVisibleWindow: () => {
      woke += 1;
    },
  });
  assert.equal(passZero, true);
  assert.equal(woke, 0);

  // 2. 托盘冷启动场景：先唤起窗口并等待监听就绪，再收发配对确认；错配 requestId 必须被拒
  let dispatchedId = "";
  let dispatchedAction = "";
  const pendingPromise = coordinator.requestConfirm({
    action: "update",
    runningTaskCount: 1,
    waitTimeoutMs: 1000,
    ensureVisibleWindow: () => {
      woke += 1;
      setTimeout(() => coordinator.setListenerReady(true), 15);
    },
    sendToRenderer: (payload) => {
      dispatchedId = payload.requestId;
      dispatchedAction = payload.action;
      return true;
    },
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(woke, 1);
  assert.equal(dispatchedAction, "update");
  assert.ok(dispatchedId.length > 0);
  assert.equal(coordinator.resolveReply("wrong-id", true), false, "错配 requestId 不得结算");
  assert.equal(coordinator.hasPending(), true);
  assert.equal(coordinator.resolveReply(dispatchedId, true), true);
  assert.equal(await pendingPromise, true);

  // 3. 渲染进程重载/崩溃时自动安全取消，绝不死锁
  const crashPromise = coordinator.requestConfirm({
    action: "quit",
    runningTaskCount: 3,
    sendToRenderer: () => true,
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(coordinator.hasPending(), true);
  coordinator.setListenerReady(false);
  assert.equal(await crashPromise, false);
  assert.equal(coordinator.hasPending(), false);

  // 4. 渲染层彻底不可用超时时走兜底回调（仍为安全无黑话文案）
  let fallbackUsed = false;
  const fbRes = await coordinator.requestConfirm({
    action: "restart",
    runningTaskCount: 1,
    waitTimeoutMs: 25,
    fallbackConfirm: (action, count) => {
      fallbackUsed = action === "restart" && count === 1;
      return false;
    },
  });
  assert.equal(fallbackUsed, true);
  assert.equal(fbRes, false);

  // 5. 模态栈回归守卫：从退出确认/关于/重启确认打开子弹窗不得强行关闭父弹窗
  const appVue = fs.readFileSync(path.join(ROOT, "src/App.vue"), "utf8");
  const updateOpenBlock = appVue.match(/function handleOpenUpdateDialog\(\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(updateOpenBlock && !updateOpenBlock.includes("aboutOpen.value = false"), "从关于弹窗打开检查更新时不得关闭关于弹窗");

  const inspectBlock = appVue.match(/function handleExitDialogInspectQueue\(\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(
    inspectBlock && !inspectBlock.includes("resolveActiveTaskConfirm") && !inspectBlock.includes("closePromptOpen.value = false"),
    "退出确认弹窗点击查看任务队列时应保持原确认弹窗在栈底，不得提前取消或关闭",
  );

  const restartConfirmVue = fs.readFileSync(path.join(ROOT, "src/components/RestartConfirmDialog.vue"), "utf8");
  const restartInspect = restartConfirmVue.match(/function handleInspectQueue\(\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(restartInspect && !restartInspect.includes('emit("cancel")'), "服务重启确认弹窗点击查看队列不得自动取消原确认框");

  const composerVue = fs.readFileSync(
    path.join(ROOT, "src/components/reader/ReaderComposerPopover.vue"),
    "utf8",
  );
  assert.ok(
    !/emit\(['"]close['"]\);\s*emit\(['"](?:openGlobalQueue|openCreateFromRef)['"]\)/.test(composerVue),
    "续聊面板打开全局队列或引用新建时不得收起续聊面板",
  );

  const readerVue = fs.readFileSync(path.join(ROOT, "src/pages/ReaderPage.vue"), "utf8");
  assert.ok(
    readerVue.includes('document.querySelector("dialog[open]")'),
    "ReaderPage 键盘/外部点击监听须在任意顶层模态窗开启时让出控制权",
  );

  const closePromptVue = fs.readFileSync(path.join(ROOT, "src/components/ClosePromptDialog.vue"), "utf8");
  assert.ok(
    closePromptVue.includes("renderedMode") && closePromptVue.includes("if (!isOpen) return;"),
    "ClosePromptDialog 关闭退场过渡期间须冻结 mode/action/runningTaskCount，禁止退场瞬间闪变成「关闭窗口」",
  );
});
