import type { AppUpdater, ProgressInfo, UpdateInfo } from "electron-updater";
import type { ProductUpdateConfig } from "../shared/product";
import {
  createInitialAppUpdateState,
  isMissingManifestError,
  isNewerSemver,
  isPrereleaseVersion,
  sanitizeUpdateErrorMessage,
  type AppUpdateActionResult,
  type AppUpdateState,
} from "../shared/updater";

export interface DesktopUpdaterOptions {
  updateConfig: ProductUpdateConfig;
  currentVersion: string;
  isPackaged: boolean;
  getReceivePrereleasePref: () => boolean | null;
  setReceivePrereleasePref: (value: boolean) => void;
  onStateChange: (state: AppUpdateState) => void;
  beforeQuitAndInstall: () => Promise<boolean>;
  /** 仅用于测试注入模拟更新器，生产环境默认加载 electron-updater */
  updater?: AppUpdater;
}

export interface DesktopUpdaterController {
  getState: () => AppUpdateState;
  scheduleStartupCheck: (delayMs?: number) => void;
  checkForUpdates: (opts?: { silent?: boolean }) => Promise<AppUpdateActionResult>;
  downloadUpdate: () => Promise<AppUpdateActionResult>;
  installNow: () => Promise<AppUpdateActionResult>;
  setReceivePrerelease: (enabled: boolean) => Promise<AppUpdateActionResult>;
  dispose: () => void;
}

const IGNORED_RELEASE_SECTION_RE =
  /^(?:安装包说明|下载说明|校验说明|文件校验|artifacts?|downloads?|checksums?)$/i;
const GENERIC_NOTES_HEADING_RE =
  /^(?:更新内容|更新说明|本版更新|变更说明|release\s*notes?|what'?s\s*changed|changelog)$/i;

export function stripReleaseNotesHtml(raw: unknown): string | null {
  if (!raw) return null;
  let text = "";
  if (typeof raw === "string") {
    text = raw;
  } else if (Array.isArray(raw)) {
    text = raw
      .map((entry) =>
        entry && typeof entry === "object" && "note" in entry
          ? String((entry as { note?: unknown }).note ?? "")
          : "",
      )
      .filter(Boolean)
      .join("\n");
  }
  if (!text.trim()) return null;

  // 1. 剥离面向网页手动下载者的「安装包说明」等尾部章节（HTML 与 Markdown 双形态）
  const withoutArtifactHtml = text.replace(
    /<h([1-6])\b[^>]*>\s*(?:安装包说明|下载说明|校验说明|文件校验|artifacts?|downloads?|checksums?)\s*<\/h\1>[\s\S]*?(?=<h[1-6]\b|$)/gi,
    "\n",
  );
  const cleaned = withoutArtifactHtml
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|li|div|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  if (!cleaned) return null;

  const keptLines: string[] = [];
  let skippingSection = false;
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const mdHeading = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    const headingCandidate = (mdHeading ? mdHeading[1] : line).trim();
    if (IGNORED_RELEASE_SECTION_RE.test(headingCandidate)) {
      skippingSection = true;
      continue;
    }
    if (mdHeading) {
      skippingSection = false;
      if (GENERIC_NOTES_HEADING_RE.test(headingCandidate)) continue;
      keptLines.push(headingCandidate);
      continue;
    }
    if (GENERIC_NOTES_HEADING_RE.test(headingCandidate)) {
      skippingSection = false;
      continue;
    }
    if (skippingSection) continue;
    keptLines.push(line);
  }

  const joined = keptLines.join("\n").trim();
  if (!joined) return null;
  return joined.length > 600 ? `${joined.slice(0, 600).trimEnd()}…` : joined;
}

function loadElectronAutoUpdater(): AppUpdater {
  // 通过 CommonJS require 加载（esbuild 打包至 dist/desktop/updater.cjs）
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require("electron-updater") as { autoUpdater: AppUpdater };
  return mod.autoUpdater;
}

export function createDesktopUpdaterController(
  options: DesktopUpdaterOptions,
): DesktopUpdaterController {
  const allowPrereleaseChannel = options.updateConfig.allowPrereleaseChannel !== false;
  const resolveInitialPrerelease = () => {
    if (!allowPrereleaseChannel) return false;
    const saved = options.getReceivePrereleasePref();
    if (typeof saved === "boolean") return saved;
    return isPrereleaseVersion(options.currentVersion);
  };

  let state: AppUpdateState = createInitialAppUpdateState({
    enabled: true,
    supported: options.isPackaged && process.platform === "win32",
    currentVersion: options.currentVersion,
    allowPrereleaseChannel,
    receivePrerelease: resolveInitialPrerelease(),
  });

  let activeUpdater: AppUpdater | null = options.updater ?? null;
  let listenersBound = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let silentCheckActive = false;
  let checkingPromise: Promise<AppUpdateActionResult> | null = null;
  let downloadingPromise: Promise<AppUpdateActionResult> | null = null;

  const emit = () => {
    options.onStateChange({ ...state });
  };

  const patchState = (patch: Partial<AppUpdateState>) => {
    state = { ...state, ...patch };
    emit();
  };

  const ensureUpdater = (): AppUpdater => {
    if (!activeUpdater) {
      activeUpdater = loadElectronAutoUpdater();
    }
    if (!listenersBound) {
      listenersBound = true;
      activeUpdater.autoDownload = false;
      activeUpdater.autoInstallOnAppQuit = true;
      activeUpdater.allowDowngrade = false;
      activeUpdater.disableWebInstaller = true;
      activeUpdater.logger = {
        info: () => undefined,
        warn: (msg: unknown) => console.warn("[updater]", msg),
        error: (msg: unknown) => console.error("[updater]", msg),
        debug: () => undefined,
      };

      activeUpdater.on("checking-for-update", () => {
        if (silentCheckActive) return;
        patchState({
          status: "checking",
          errorMessage: null,
        });
      });

      activeUpdater.on("update-available", (info: UpdateInfo) => {
        silentCheckActive = false;
        const candidateVersion = String(info.version || "").trim();
        const disallowedPrerelease =
          (!allowPrereleaseChannel || !state.receivePrerelease) &&
          Boolean(candidateVersion && isPrereleaseVersion(candidateVersion));
        if (
          !candidateVersion ||
          disallowedPrerelease ||
          !isNewerSemver(candidateVersion, options.currentVersion)
        ) {
          patchState({
            status: "not-available",
            availableVersion: null,
            releaseDate: null,
            releaseSummary: null,
            progressPercent: null,
            transferredBytes: 0,
            totalBytes: 0,
            bytesPerSecond: 0,
            lastCheckedAt: new Date().toISOString(),
            errorMessage: null,
          });
          return;
        }
        patchState({
          status: "available",
          availableVersion: candidateVersion,
          releaseDate: info.releaseDate ? String(info.releaseDate) : null,
          releaseSummary: stripReleaseNotesHtml(info.releaseNotes),
          progressPercent: null,
          transferredBytes: 0,
          totalBytes: 0,
          bytesPerSecond: 0,
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        });
      });

      activeUpdater.on("update-not-available", () => {
        silentCheckActive = false;
        patchState({
          status: "not-available",
          availableVersion: null,
          releaseDate: null,
          releaseSummary: null,
          progressPercent: null,
          transferredBytes: 0,
          totalBytes: 0,
          bytesPerSecond: 0,
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        });
      });

      activeUpdater.on("download-progress", (progress: ProgressInfo) => {
        // 尚无总量时，传输库也可能报告 0；不要把等待误报成已知的零进度。
        const total = Number.isFinite(progress.total) && progress.total > 0 ? progress.total : 0;
        const transferred = Number.isFinite(progress.transferred) ? Math.max(0, progress.transferred) : 0;
        const pct = total > 0 && Number.isFinite(progress.percent)
          ? Math.max(0, Math.min(100, Math.round(progress.percent)))
          : null;
        patchState({
          status: "downloading",
          progressPercent: pct,
          transferredBytes: transferred,
          totalBytes: total,
          bytesPerSecond: Math.max(0, Number(progress.bytesPerSecond) || 0),
          errorMessage: null,
        });
      });

      activeUpdater.on("update-downloaded", (info: UpdateInfo) => {
        patchState({
          status: "downloaded",
          availableVersion: String(info.version || state.availableVersion || "").trim() || null,
          releaseDate: info.releaseDate ? String(info.releaseDate) : state.releaseDate,
          releaseSummary: stripReleaseNotesHtml(info.releaseNotes) ?? state.releaseSummary,
          progressPercent: 100,
          errorMessage: null,
        });
      });

      activeUpdater.on("error", (err: Error) => {
        const wasSilent = silentCheckActive;
        silentCheckActive = false;
        if (!downloadingPromise && isMissingManifestError(err)) {
          console.info("[updater] target release manifest unavailable, treating as up-to-date");
          patchState({
            status: "not-available",
            availableVersion: null,
            releaseDate: null,
            releaseSummary: null,
            progressPercent: null,
            transferredBytes: 0,
            totalBytes: 0,
            bytesPerSecond: 0,
            lastCheckedAt: new Date().toISOString(),
            errorMessage: null,
          });
          return;
        }
        console.error("[updater]", err);
        if (wasSilent) {
          // 启动静默检查失败不打扰用户，不向界面弹错
          return;
        }
        patchState({
          status: "error",
          progressPercent: null,
          errorMessage: sanitizeUpdateErrorMessage(err),
        });
      });
    }
    return activeUpdater;
  };

  const applyChannelConfig = (updater: AppUpdater) => {
    const usePrerelease = allowPrereleaseChannel && state.receivePrerelease;
    const channel = usePrerelease ? "beta" : "latest";
    updater.allowPrerelease = usePrerelease;
    // electron-updater 的 `channel` setter 会隐式把 `allowDowngrade` 置为 true，
    // 必须在写入 channel 与 setFeedURL 之后显式锁回 allowDowngrade = false。
    updater.channel = channel;

    if (options.updateConfig.provider === "github") {
      updater.setFeedURL({
        provider: "github",
        owner: options.updateConfig.owner,
        repo: options.updateConfig.repo,
        releaseType: usePrerelease ? "prerelease" : "release",
        channel,
      });
    } else {
      updater.setFeedURL({
        provider: "generic",
        url: options.updateConfig.url,
        channel,
      });
    }
    updater.allowDowngrade = false;
  };

  const checkForUpdates = async (
    opts: { silent?: boolean } = {},
  ): Promise<AppUpdateActionResult> => {
    if (!state.supported) {
      if (!opts.silent) {
        patchState({
          status: "error",
          errorMessage: "开发运行模式下暂不支持自动更新，请使用已安装的桌面端体验。",
        });
      }
      return { ok: false, message: "当前运行模式不支持自动更新" };
    }
    if (downloadingPromise) {
      return { ok: false, message: "正在下载更新，请等待下载完成。" };
    }
    if (checkingPromise) {
      return checkingPromise;
    }

    const silent = Boolean(opts.silent);
    silentCheckActive = silent;
    const updater = ensureUpdater();
    applyChannelConfig(updater);
    if (!silent) {
      patchState({
        status: "checking",
        errorMessage: null,
      });
    }

    checkingPromise = (async () => {
      try {
        await updater.checkForUpdates();
        return { ok: true };
      } catch (err) {
        if (isMissingManifestError(err)) {
          console.info("[updater] checkForUpdates found no newer manifest, treating as up-to-date");
          patchState({
            status: "not-available",
            availableVersion: null,
            releaseDate: null,
            releaseSummary: null,
            progressPercent: null,
            transferredBytes: 0,
            totalBytes: 0,
            bytesPerSecond: 0,
            lastCheckedAt: new Date().toISOString(),
            errorMessage: null,
          });
          return { ok: true };
        }
        console.error("[updater] checkForUpdates failed:", err);
        const msg = sanitizeUpdateErrorMessage(err);
        if (!silent) {
          patchState({
            status: "error",
            progressPercent: null,
            errorMessage: msg,
          });
        }
        return { ok: false, message: msg };
      } finally {
        silentCheckActive = false;
        checkingPromise = null;
      }
    })();

    return checkingPromise;
  };

  const downloadUpdate = async (): Promise<AppUpdateActionResult> => {
    if (!state.supported) {
      return { ok: false, message: "当前运行模式不支持自动更新" };
    }
    if (state.status === "downloaded") {
      return { ok: true };
    }
    if (downloadingPromise) {
      return downloadingPromise;
    }
    if (state.status !== "available" && state.status !== "error") {
      return { ok: false, message: "当前没有可下载的更新。" };
    }
    const updater = ensureUpdater();
    patchState({
      status: "downloading",
      progressPercent: null,
      transferredBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      errorMessage: null,
    });
    downloadingPromise = (async () => {
      try {
        await updater.downloadUpdate();
        return { ok: true };
      } catch (err) {
        console.error("[updater] downloadUpdate failed:", err);
        const msg = sanitizeUpdateErrorMessage(err);
        patchState({
          status: "error",
          progressPercent: null,
          errorMessage: msg,
        });
        return { ok: false, message: msg };
      } finally {
        downloadingPromise = null;
      }
    })();
    return downloadingPromise;
  };

  const installNow = async (): Promise<AppUpdateActionResult> => {
    if (!state.supported || state.status !== "downloaded") {
      return { ok: false, message: "尚未下载就绪的更新包。" };
    }
    const proceed = await options.beforeQuitAndInstall();
    if (!proceed) {
      return { ok: false, canceled: true };
    }
    try {
      const updater = ensureUpdater();
      updater.quitAndInstall(true, true);
      return { ok: true };
    } catch (err) {
      console.error("[updater] quitAndInstall failed:", err);
      const msg = sanitizeUpdateErrorMessage(err);
      patchState({
        status: "error",
        errorMessage: msg,
      });
      return { ok: false, message: msg };
    }
  };

  const setReceivePrerelease = async (enabled: boolean): Promise<AppUpdateActionResult> => {
    if (!allowPrereleaseChannel) {
      return { ok: false, message: "当前发行版未开放预览版通道。" };
    }
    if (checkingPromise || downloadingPromise) {
      return { ok: false, message: "正在检查或下载更新，请稍后再切换通道。" };
    }
    const nextValue = Boolean(enabled);
    options.setReceivePrereleasePref(nextValue);
    patchState({
      receivePrerelease: nextValue,
      availableVersion: null,
      releaseDate: null,
      releaseSummary: null,
      progressPercent: null,
      transferredBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      errorMessage: null,
    });
    // 切换预览版开关后立即重新检查更新
    return await checkForUpdates({ silent: false });
  };

  const scheduleStartupCheck = (delayMs = 5000) => {
    if (!state.supported || startupTimer) return;
    startupTimer = setTimeout(() => {
      startupTimer = null;
      void checkForUpdates({ silent: true });
    }, Math.max(0, delayMs));
    startupTimer.unref?.();
  };

  const dispose = () => {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
  };

  return {
    getState: () => ({ ...state }),
    scheduleStartupCheck,
    checkForUpdates,
    downloadUpdate,
    installNow,
    setReceivePrerelease,
    dispose,
  };
}
