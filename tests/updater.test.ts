import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { AppUpdater } from "electron-updater";
import { createDesktopUpdaterController } from "../desktop/updater";
import {
  mergeDesktopPrefsPatch,
  normalizeDesktopPrefsRecord,
} from "../desktop/roamer-protocol.mjs";
import {
  buildElectronBuilderConfig,
  validateProductConfig,
} from "../scripts/product-config.mjs";
import {
  formatBytesCompact,
  formatCheckedAtLabel,
  isMissingManifestError,
  isPrereleaseVersion,
  resolveReleaseChannelForVersion,
  sanitizeUpdateErrorMessage,
  type AppUpdateState,
} from "../shared/updater";
import {
  getPrivacyPolicySections,
  getVisibleOpenSourceNotices,
  renderPrivacyMarkdown,
  type OpenSourceNoticesManifest,
} from "../shared/compliance";
import thirdPartyNoticesJson from "../shared/third-party-notices.json";
import { listBuiltinReleaseHistory } from "../shared/release-notes";
import {
  FLUENT_ICON_PATHS,
  MD3_ICON_PATHS,
  resolveIconPath,
  type IconName,
} from "../src/icons";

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
  channel: string | null = null;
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
