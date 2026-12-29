import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
  buildProxiedApiHeaders,
  mergeDesktopPrefsPatch,
  normalizeDesktopPrefsRecord,
  ROAMER_APP_ORIGIN_URL,
  sanitizeMigratedLocalStorage,
} from "./roamer-protocol.mjs";

export function resolveUnpackedDistDir(appPath, isPackaged) {
  if (isPackaged) {
    return path.join(appPath.replace(/app\.asar$/i, "app.asar.unpacked"), "dist");
  }
  if (process.env.ROAMER_DIST_DIR?.trim()) {
    return path.resolve(process.env.ROAMER_DIST_DIR.trim());
  }
  const defaultBuildDist = path.join(appPath, "build", "default", "dist");
  if (fs.existsSync(path.join(defaultBuildDist, "server", "index.mjs"))) {
    return defaultBuildDist;
  }
  return path.join(appPath, "dist");
}

export function loadDesktopProductConfig(app) {
  const defaults = {
    appId: "com.michaelcookies.chatroamer",
    productName: "会话漫游机",
    dataFolderName: "ChatRoamer",
  };
  const appPath = app.getAppPath();
  const distDir = resolveUnpackedDistDir(appPath, app.isPackaged);
  const candidates = [
    process.env.ROAMER_RESOLVED_PRODUCT_PATH,
    path.join(distDir, "server", "product.resolved.json"),
    path.join(appPath, "build", "default", "dist", "server", "product.resolved.json"),
    path.join(appPath, "dist", "server", "product.resolved.json"),
    path.join(appPath, "product.json"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const raw = JSON.parse(fs.readFileSync(candidate, "utf-8"));
      if (raw && typeof raw === "object") {
        return {
          appId: typeof raw.appId === "string" && raw.appId.trim() ? raw.appId.trim() : defaults.appId,
          productName:
            typeof raw.productName === "string" && raw.productName.trim() ? raw.productName.trim() : defaults.productName,
          dataFolderName:
            typeof raw.dataFolderName === "string" && raw.dataFolderName.trim()
              ? raw.dataFolderName.trim()
              : defaults.dataFolderName,
          update:
            raw.update && typeof raw.update === "object" && !Array.isArray(raw.update)
              ? raw.update
              : null,
        };
      }
    } catch {
      // ignore invalid config candidate
    }
  }
  return defaults;
}

export function hasTrayArg(argv) {
  return Array.isArray(argv) && argv.some((arg) => arg === "--tray" || arg === "--background");
}

export function readPreferredDesktopPort(dataDir) {
  try {
    const filePath = path.join(dataDir, "mcp.json");
    if (!fs.existsSync(filePath)) return 18180;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    const p = raw?.preferredPort;
    if (typeof p === "number" && Number.isInteger(p) && p >= 1024 && p <= 65535) {
      return p;
    }
  } catch {
    // ignore malformed config
  }
  return 18180;
}

export function createServerWorkerController({
  dialog,
  productName,
  onReady,
  onTaskCount,
  onUnexpectedDrop,
}) {
  let serverWorker = null;
  let workerShuttingDown = false;

  function hasActiveWorker() {
    return Boolean(serverWorker);
  }

  function startServerWorker(paths, preferredPort) {
    return new Promise((resolve, reject) => {
      workerShuttingDown = false;
      const generationToken = crypto.randomBytes(32).toString("hex");
      const worker = new Worker(pathToFileURL(paths.workerEntry), {
        workerData: {
          serverEntry: paths.serverEntry,
          clientDistDir: paths.clientDistDir,
          stdioEntryPath: paths.stdioEntryPath,
          dataDir: paths.dataDir,
          preferredPort,
          execPath: process.execPath,
          isPackaged: paths.isPackaged,
          desktopAuthToken: generationToken,
        },
      });
      serverWorker = worker;
      let settled = false;

      const cleanupStartup = () => {
        worker.off("message", onMessage);
        worker.off("error", onStartupError);
        worker.off("exit", onStartupExit);
      };

      const onMessage = (msg) => {
        if (!msg || settled) return;
        if (msg.type === "ready") {
          settled = true;
          cleanupStartup();
          onReady({
            token: generationToken,
            runningCount: Math.max(0, Number(msg.runningCount) || 0),
          });
          resolve({ url: msg.url, port: msg.port });
        } else if (msg.type === "error") {
          settled = true;
          cleanupStartup();
          reject(new Error(msg.error || "档案馆后台线程启动失败"));
        }
      };

      const onStartupError = (err) => {
        if (settled) return;
        settled = true;
        cleanupStartup();
        reject(err);
      };

      const onStartupExit = (code) => {
        if (settled) return;
        settled = true;
        cleanupStartup();
        reject(new Error(`档案馆后台线程意外退出 (code=${code})`));
      };

      worker.on("message", onMessage);
      worker.on("message", (msg) => {
        if (msg && msg.type === "task-count") {
          onTaskCount(Math.max(0, Number(msg.count) || 0));
        }
      });
      worker.on("error", onStartupError);
      worker.on("exit", onStartupExit);
      worker.on("error", (err) => {
        if (!settled || workerShuttingDown || serverWorker !== worker) return;
        serverWorker = null;
        onUnexpectedDrop();
        const msg = err instanceof Error ? err.message : String(err);
        dialog.showErrorBox(`${productName}后台服务异常`, msg);
      });
      worker.on("exit", (code) => {
        if (!settled || workerShuttingDown || serverWorker !== worker) return;
        serverWorker = null;
        onUnexpectedDrop();
        if (code !== 0) {
          dialog.showErrorBox(`${productName}后台服务意外退出`, `后台线程已退出 (code=${code})，请重启应用。`);
        }
      });
    });
  }

  async function stopServerWorker() {
    const worker = serverWorker;
    onUnexpectedDrop();
    if (!worker || workerShuttingDown) return;
    workerShuttingDown = true;
    serverWorker = null;

    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        void worker.terminate().finally(resolve);
      }, 1500);

      const onShutdownMessage = (msg) => {
        if (msg && msg.type === "shutdown-complete") {
          finish();
        }
      };

      const finish = () => {
        clearTimeout(timer);
        worker.off("message", onShutdownMessage);
        void worker.terminate().finally(resolve);
      };

      worker.on("message", onShutdownMessage);
      worker.once("exit", () => {
        clearTimeout(timer);
        worker.off("message", onShutdownMessage);
        resolve();
      });

      try {
        worker.postMessage({ type: "shutdown" });
      } catch {
        finish();
      }
    });
  }

  return {
    hasActiveWorker,
    startServerWorker,
    stopServerWorker,
  };
}

export function createDesktopStorageRuntime({
  app,
  baseUserDataDir,
  defaultAppDataDir,
  storageConfigFile,
  desktopPrefsFile,
}) {
  function readDesktopPrefs() {
    try {
      if (!fs.existsSync(desktopPrefsFile)) return normalizeDesktopPrefsRecord(null);
      const raw = JSON.parse(fs.readFileSync(desktopPrefsFile, "utf-8"));
      return normalizeDesktopPrefsRecord(raw);
    } catch {
      return normalizeDesktopPrefsRecord(null);
    }
  }

  function writeDesktopPrefs(patch) {
    const prev = readDesktopPrefs();
    const next = mergeDesktopPrefsPatch(prev, patch);
    fs.mkdirSync(baseUserDataDir, { recursive: true });
    const tmp = `${desktopPrefsFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf-8");
    fs.renameSync(tmp, desktopPrefsFile);
    return next;
  }

  function applyAutoLaunchSetting(prefs) {
    if (!app.isPackaged || process.platform !== "win32") return;
    try {
      app.setLoginItemSettings({
        openAtLogin: Boolean(prefs.autoLaunch),
        path: process.execPath,
        args: ["--tray"],
      });
    } catch {
      // ignore OS login item update failures
    }
  }

  function buildTraySettingsPayload() {
    const prefs = readDesktopPrefs();
    return {
      closeBehavior: prefs.closeBehavior,
      closeToTray: prefs.closeToTray,
      autoLaunch: prefs.autoLaunch,
      canAutoLaunch: Boolean(app.isPackaged && process.platform === "win32"),
    };
  }

  function isDirectoryWritable(dirPath) {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      const probe = path.join(dirPath, `.write-test-${process.pid}`);
      fs.writeFileSync(probe, "ok", "utf-8");
      fs.rmSync(probe, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  function readCustomDataDir() {
    try {
      if (!fs.existsSync(storageConfigFile)) return null;
      const raw = JSON.parse(fs.readFileSync(storageConfigFile, "utf-8"));
      if (raw && typeof raw.customDataDir === "string" && raw.customDataDir.trim()) {
        return path.resolve(raw.customDataDir.trim());
      }
    } catch {
      // ignore malformed storage-config.json
    }
    return null;
  }

  function writeCustomDataDir(customDir) {
    fs.mkdirSync(baseUserDataDir, { recursive: true });
    if (customDir && customDir.trim()) {
      const tmp = `${storageConfigFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ customDataDir: path.resolve(customDir.trim()) }, null, 2), "utf-8");
      fs.renameSync(tmp, storageConfigFile);
    } else {
      fs.rmSync(storageConfigFile, { force: true });
    }
  }

  function resolveDesktopPaths() {
    const appPath = app.getAppPath();
    const isPackaged = app.isPackaged;
    const exeDir = path.dirname(app.getPath("exe"));
    const unpackedRoot = isPackaged
      ? appPath.replace(/app\.asar$/i, "app.asar.unpacked")
      : appPath;
    const distDir = resolveUnpackedDistDir(appPath, isPackaged);
    const clientDistDir = path.join(distDir, "client");
    const serverEntry = path.join(distDir, "server", "index.mjs");
    const stdioEntryPath = path.join(distDir, "server", "mcp.mjs");
    const workerEntry = path.join(unpackedRoot, "desktop", "server-worker.mjs");

    let dataDir;
    let defaultDataDir;
    let isPortable = false;
    let isCustomDataDir = false;

    if (!isPackaged) {
      dataDir = path.join(appPath, ".local");
      defaultDataDir = dataDir;
    } else {
      const portableDir = path.join(exeDir, ".local");
      const portableFlag = path.join(exeDir, "portable");
      if (
        (fs.existsSync(portableFlag) || fs.existsSync(portableDir)) &&
        isDirectoryWritable(portableDir)
      ) {
        dataDir = portableDir;
        defaultDataDir = portableDir;
        isPortable = true;
      } else {
        defaultDataDir = defaultAppDataDir;
        const customDir = readCustomDataDir();
        if (customDir && isDirectoryWritable(customDir)) {
          dataDir = customDir;
          isCustomDataDir = path.resolve(customDir).toLowerCase() !== path.resolve(defaultDataDir).toLowerCase();
        } else {
          dataDir = defaultAppDataDir;
          fs.mkdirSync(dataDir, { recursive: true });
        }
      }
    }

    return {
      appPath,
      isPackaged,
      distDir,
      clientDistDir,
      serverEntry,
      stdioEntryPath,
      workerEntry,
      dataDir,
      defaultDataDir,
      isPortable,
      isCustomDataDir,
    };
  }

  return {
    readDesktopPrefs,
    writeDesktopPrefs,
    applyAutoLaunchSetting,
    buildTraySettingsPayload,
    isDirectoryWritable,
    readCustomDataDir,
    writeCustomDataDir,
    resolveDesktopPaths,
  };
}

export function createLegacyLocalStorageMigrator({
  BrowserWindow,
  session,
  baseUserDataDir,
  readDesktopPrefs,
  writeDesktopPrefs,
  setMigrationSeedActive,
}) {
  let localStorageMigrationPromise = null;

  return async function migrateLegacyLocalStorageIfNeeded(preferredPort) {
    const prefs = readDesktopPrefs();
    if (prefs.localStorageMigrated) return;
    const levelDbDir = path.join(baseUserDataDir, "Local Storage", "leveldb");
    if (!fs.existsSync(levelDbDir)) {
      writeDesktopPrefs({ localStorageMigrated: true });
      return;
    }
    if (localStorageMigrationPromise) {
      await localStorageMigrationPromise;
      return;
    }
    localStorageMigrationPromise = (async () => {
      const probeUrl = `http://127.0.0.1:${preferredPort}/__roamer_ls_migrate__`;
      let httpIntercepted = false;
      let probeWin = null;
      const timeoutGuard = new Promise((resolve) => setTimeout(resolve, 2500));
      try {
        await Promise.race([
          (async () => {
            session.defaultSession.protocol.handle("http", (req) => {
              if (req.url === probeUrl) {
                return new Response('<!doctype html><meta charset="utf-8"><title></title>', {
                  status: 200,
                  headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
                });
              }
              return new Response("Not Found", { status: 404 });
            });
            httpIntercepted = true;
            probeWin = new BrowserWindow({
              show: false,
              width: 160,
              height: 120,
              webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
              },
            });
            await probeWin.loadURL(probeUrl);
            const rawJson = await probeWin.webContents.executeJavaScript(
              "JSON.stringify(Object.assign({}, window.localStorage))",
              true,
            );
            session.defaultSession.protocol.unhandle("http");
            httpIntercepted = false;

            const legacyRaw = typeof rawJson === "string" ? JSON.parse(rawJson) : {};
            const preliminary = sanitizeMigratedLocalStorage(legacyRaw);
            if (Object.keys(preliminary).length > 0) {
              setMigrationSeedActive(true);
              await probeWin.loadURL(`${ROAMER_APP_ORIGIN_URL}/__roamer_ls_seed__`);
              const existingJson = await probeWin.webContents.executeJavaScript(
                "JSON.stringify(Object.keys(window.localStorage))",
                true,
              );
              const existingKeys = Array.isArray(JSON.parse(existingJson)) ? JSON.parse(existingJson) : [];
              const finalEntries = sanitizeMigratedLocalStorage(legacyRaw, new Set(existingKeys));
              if (Object.keys(finalEntries).length > 0) {
                const payloadLiteral = JSON.stringify(finalEntries);
                await probeWin.webContents.executeJavaScript(
                  `(() => { const entries = ${payloadLiteral}; for (const [k, v] of Object.entries(entries)) { window.localStorage.setItem(k, v); } return Object.keys(entries).length; })()`,
                  true,
                );
              }
            }
            writeDesktopPrefs({ localStorageMigrated: true });
          })(),
          timeoutGuard,
        ]);
      } catch {
        writeDesktopPrefs({ localStorageMigrated: true });
      } finally {
        setMigrationSeedActive(false);
        if (httpIntercepted) {
          try {
            session.defaultSession.protocol.unhandle("http");
          } catch {
            // ignore
          }
        }
        if (probeWin && !probeWin.isDestroyed()) {
          probeWin.destroy();
        }
      }
    })();
    try {
      await localStorageMigrationPromise;
    } finally {
      localStorageMigrationPromise = null;
    }
  };
}

export function registerDesktopStorageAndTrayIpc({
  app,
  dialog,
  ipcMain,
  shell,
  isTrustedIpcSender,
  getMainWindow,
  storage,
  getActiveServiceAuth,
  ensureService,
  confirmProceedWithActiveTasks,
  prepareForDataDirSwitchAndStopWorker,
  refreshTrayMenu,
}) {
  const {
    writeDesktopPrefs,
    applyAutoLaunchSetting,
    buildTraySettingsPayload,
    isDirectoryWritable,
    writeCustomDataDir,
    resolveDesktopPaths,
  } = storage;

  ipcMain.handle("archive:pick-directory", async (event, defaultPath) => {
    if (!isTrustedIpcSender(event)) return null;
    const opts = {
      title: "选择对话数据目录",
      properties: ["openDirectory"],
    };
    if (typeof defaultPath === "string" && defaultPath.trim()) {
      const candidate = path.resolve(defaultPath.trim());
      if (fs.existsSync(candidate)) {
        opts.defaultPath = candidate;
      }
    }
    const win = getMainWindow();
    const result = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle("archive:get-data-storage", (event) => {
    if (!isTrustedIpcSender(event)) return null;
    const paths = resolveDesktopPaths();
    return {
      currentDir: paths.dataDir,
      defaultDir: paths.defaultDataDir,
      isCustom: paths.isCustomDataDir,
      isPortable: paths.isPortable,
    };
  });

  ipcMain.handle("archive:open-data-dir", async (event) => {
    if (!isTrustedIpcSender(event)) return null;
    const paths = resolveDesktopPaths();
    fs.mkdirSync(paths.dataDir, { recursive: true });
    await shell.openPath(paths.dataDir);
    return paths.dataDir;
  });

  ipcMain.handle("archive:open-directory-path", async (event, rawTargetDir) => {
    if (!isTrustedIpcSender(event)) return { ok: false, error: "未授权的窗口来源" };
    if (typeof rawTargetDir !== "string" || !rawTargetDir.trim()) {
      return { ok: false, error: "目录路径不能为空" };
    }
    const candidate = path.resolve(rawTargetDir.trim());
    const canon = (p) => {
      try {
        const real = fs.realpathSync.native(path.resolve(p));
        return process.platform === "win32" ? real.toLowerCase() : real;
      } catch {
        const abs = path.resolve(p);
        return process.platform === "win32" ? abs.toLowerCase() : abs;
      }
    };
    let stat;
    try {
      stat = fs.statSync(candidate);
    } catch {
      return { ok: false, error: "该目录当前不存在" };
    }
    if (!stat.isDirectory()) {
      return { ok: false, error: "目标路径不是有效文件夹" };
    }
    const paths = resolveDesktopPaths();
    const allowedDirs = new Set([canon(paths.dataDir), canon(paths.defaultDataDir)]);
    try {
      let auth = getActiveServiceAuth();
      if (!auth.port || !auth.token) {
        await ensureService();
        auth = getActiveServiceAuth();
      }
      const headers = buildProxiedApiHeaders({}, auth.token);
      const [srcRes, pkgRes] = await Promise.all([
        fetch(`http://127.0.0.1:${auth.port}/api/sources`, { headers }),
        fetch(`http://127.0.0.1:${auth.port}/api/plugins`, { headers }),
      ]);
      for (const res of [srcRes, pkgRes]) {
        if (!res.ok) continue;
        const payload = await res.json();
        const list = Array.isArray(payload?.sources)
          ? payload.sources
          : Array.isArray(payload?.plugins)
            ? payload.plugins
            : [];
        for (const item of list) {
          if (typeof item?.rootDir === "string" && item.rootDir.trim()) {
            allowedDirs.add(canon(item.rootDir));
          }
          if (Array.isArray(item?.extraRootDirs)) {
            for (const extra of item.extraRootDirs) {
              if (typeof extra === "string" && extra.trim()) allowedDirs.add(canon(extra));
            }
          }
          if (Array.isArray(item?.storageProfiles)) {
            for (const prof of item.storageProfiles) {
              if (typeof prof?.rootDir === "string" && prof.rootDir.trim()) {
                allowedDirs.add(canon(prof.rootDir));
              }
            }
          }
        }
      }
    } catch {
      // 若后台列表获取失败，仅放行基础应用数据目录
    }
    if (!allowedDirs.has(canon(candidate))) {
      return { ok: false, error: "仅允许打开已登记的会话存储目录" };
    }
    const openErr = await shell.openPath(candidate);
    if (openErr) {
      return { ok: false, error: openErr };
    }
    return { ok: true };
  });

  ipcMain.handle("archive:set-data-dir", async (event, targetDir) => {
    if (!isTrustedIpcSender(event)) return { ok: false, error: "未授权的窗口来源" };
    const paths = resolveDesktopPaths();
    if (paths.isPortable) {
      return { ok: false, error: "便携模式固定使用程序同级 .local 目录" };
    }
    const trimmed = typeof targetDir === "string" ? targetDir.trim() : "";
    const nextDir = trimmed ? path.resolve(trimmed) : paths.defaultDataDir;
    if (path.parse(nextDir).root.toLowerCase() === nextDir.toLowerCase()) {
      return { ok: false, error: "请选择具体文件夹，不能直接使用磁盘根目录" };
    }
    if (nextDir.toLowerCase() === path.resolve(paths.appPath).toLowerCase()) {
      return { ok: false, error: "不能使用程序安装资源目录作为数据目录" };
    }
    if (!isDirectoryWritable(nextDir)) {
      return { ok: false, error: "所选目录不可写，请更换有写入权限的文件夹" };
    }
    const sameDir = nextDir.toLowerCase() === path.resolve(paths.dataDir).toLowerCase();
    const isCustomChoice = trimmed && nextDir.toLowerCase() !== path.resolve(paths.defaultDataDir).toLowerCase();
    if (sameDir) {
      writeCustomDataDir(isCustomChoice ? nextDir : null);
      return { ok: true, restarted: false };
    }

    const proceed = await confirmProceedWithActiveTasks("switch-data-dir");
    if (!proceed) {
      return { ok: false, error: "已取消操作，后台任务仍在运行" };
    }
    await prepareForDataDirSwitchAndStopWorker();
    for (const filename of [
      "meta.json",
      "sources.json",
      "mcp.json",
      "mailbox.json",
      "preferences.json",
      "usage-stats.json",
      "plugins-registry.json",
      "theme-preloads.json",
      "model-catalog.json",
    ]) {
      const srcFile = path.join(paths.dataDir, filename);
      const dstFile = path.join(nextDir, filename);
      if (fs.existsSync(srcFile) && !fs.existsSync(dstFile)) {
        fs.copyFileSync(srcFile, dstFile);
      }
    }
    for (const dirName of ["plugins", "themes"]) {
      const srcDir = path.join(paths.dataDir, dirName);
      const dstDir = path.join(nextDir, dirName);
      if (fs.existsSync(srcDir) && !fs.existsSync(dstDir)) {
        try {
          fs.cpSync(srcDir, dstDir, { recursive: true, force: false });
        } catch {
          // ignore partial directory migration failure
        }
      }
    }
    const oldWrapper = path.join(paths.dataDir, "hook-bridge.cmd");
    if (fs.existsSync(oldWrapper)) {
      try {
        const cmdRaw = fs.readFileSync(oldWrapper, "utf-8");
        const patchedCmd = cmdRaw.replace(/"--data-dir=[^"]+"/g, `"--data-dir=${nextDir}"`);
        fs.writeFileSync(oldWrapper, patchedCmd, "utf-8");
      } catch {
        // ignore old hook-bridge wrapper update failure
      }
    }
    writeCustomDataDir(isCustomChoice ? nextDir : null);
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 60);
    return { ok: true, restarted: true };
  });

  ipcMain.handle("archive:get-tray-settings", (event) => {
    if (!isTrustedIpcSender(event)) return null;
    return buildTraySettingsPayload();
  });

  ipcMain.handle("archive:set-tray-settings", (event, patch) => {
    if (!isTrustedIpcSender(event) || !patch || typeof patch !== "object") return null;
    const next = writeDesktopPrefs({
      closeBehavior:
        patch.closeBehavior === "ask" || patch.closeBehavior === "tray" || patch.closeBehavior === "quit"
          ? patch.closeBehavior
          : undefined,
      closeToTray: typeof patch.closeToTray === "boolean" ? patch.closeToTray : undefined,
      autoLaunch: typeof patch.autoLaunch === "boolean" ? patch.autoLaunch : undefined,
    });
    applyAutoLaunchSetting(next);
    refreshTrayMenu();
    return buildTraySettingsPayload();
  });
}

export async function setupDesktopUpdater({
  app,
  ipcMain,
  product,
  importMetaUrl,
  isTrustedIpcSender,
  storage,
  onStateChange,
  beforeQuitAndInstall,
}) {
  if (!product.update) return null;
  const paths = storage.resolveDesktopPaths();
  const candidates = [
    path.join(paths.distDir, "desktop", "updater.cjs"),
    path.join(paths.appPath, "dist", "desktop", "updater.cjs"),
  ];
  const updaterBundle = candidates.find((p) => fs.existsSync(p));
  if (!updaterBundle) return null;

  try {
    const requireFromMain = createRequire(importMetaUrl);
    const mod = requireFromMain(updaterBundle);
    const factory =
      mod?.createDesktopUpdaterController ?? mod?.default?.createDesktopUpdaterController;
    if (typeof factory !== "function") return null;

    const controller = factory({
      updateConfig: product.update,
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      getReceivePrereleasePref: () => storage.readDesktopPrefs().receivePrerelease,
      setReceivePrereleasePref: (value) => {
        storage.writeDesktopPrefs({ receivePrerelease: Boolean(value) });
      },
      onStateChange,
      beforeQuitAndInstall,
    });

    ipcMain.handle("archive:update-get-state", (event) => {
      if (!isTrustedIpcSender(event) || !controller) return null;
      return controller.getState();
    });
    ipcMain.handle("archive:update-check", async (event) => {
      if (!isTrustedIpcSender(event) || !controller) {
        return { ok: false, message: "更新服务不可用" };
      }
      return await controller.checkForUpdates({ silent: false });
    });
    ipcMain.handle("archive:update-download", async (event) => {
      if (!isTrustedIpcSender(event) || !controller) {
        return { ok: false, message: "更新服务不可用" };
      }
      return await controller.downloadUpdate();
    });
    ipcMain.handle("archive:update-install", async (event) => {
      if (!isTrustedIpcSender(event) || !controller) {
        return { ok: false, message: "更新服务不可用" };
      }
      return await controller.installNow();
    });
    ipcMain.handle("archive:update-set-prerelease", async (event, enabled) => {
      if (!isTrustedIpcSender(event) || !controller) {
        return { ok: false, message: "更新服务不可用" };
      }
      return await controller.setReceivePrerelease(Boolean(enabled));
    });

    controller.scheduleStartupCheck(5000);
    return controller;
  } catch (err) {
    console.error("[updater] failed to initialize desktop updater:", err);
    return null;
  }
}
