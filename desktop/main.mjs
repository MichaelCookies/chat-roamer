import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from "electron";

function resolveUnpackedDistDir(appPath, isPackaged) {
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

function loadDesktopProductConfig() {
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
        };
      }
    } catch {
      // ignore invalid config candidate
    }
  }
  return defaults;
}

const PRODUCT = loadDesktopProductConfig();
app.setName(PRODUCT.productName);
if (process.platform === "win32" && PRODUCT.appId) {
  app.setAppUserModelId(PRODUCT.appId);
}

const BASE_USER_DATA_DIR = path.join(app.getPath("appData"), PRODUCT.dataFolderName);
app.setPath("userData", BASE_USER_DATA_DIR);
const DEFAULT_APP_DATA_DIR = path.join(BASE_USER_DATA_DIR, "data");
const STORAGE_CONFIG_FILE = path.join(BASE_USER_DATA_DIR, "storage-config.json");
const DESKTOP_PREFS_FILE = path.join(BASE_USER_DATA_DIR, "desktop-prefs.json");

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
  process.exit(0);
}

app.commandLine.appendSwitch("enable-smooth-scrolling");
app.commandLine.appendSwitch(
  "enable-features",
  "WindowsScrollingPersonality,PercentBasedScrolling,OverlayScrollbar",
);

let mainWindow = null;
let closePromptListenerReady = false;
let serverWorker = null;
let workerShuttingDown = false;
let appBaseUrl = "";
let activePort = 0;
let runningTaskCount = 0;
let tray = null;
let isQuitting = false;
let sessionEnding = false;
let serviceStartPromise = null;

function hasTrayArg(argv) {
  return Array.isArray(argv) && argv.some((arg) => arg === "--tray" || arg === "--background");
}

function normalizeCloseBehavior(rawBehavior, legacyCloseToTray) {
  if (rawBehavior === "ask" || rawBehavior === "tray" || rawBehavior === "quit") {
    return rawBehavior;
  }
  if (typeof legacyCloseToTray === "boolean") {
    return legacyCloseToTray ? "tray" : "quit";
  }
  return "ask";
}

function readDesktopPrefs() {
  const defaults = { closeBehavior: "ask", closeToTray: true, autoLaunch: false };
  try {
    if (!fs.existsSync(DESKTOP_PREFS_FILE)) return defaults;
    const raw = JSON.parse(fs.readFileSync(DESKTOP_PREFS_FILE, "utf-8"));
    const closeBehavior = normalizeCloseBehavior(raw?.closeBehavior, raw?.closeToTray);
    return {
      closeBehavior,
      closeToTray: closeBehavior !== "quit",
      autoLaunch: typeof raw?.autoLaunch === "boolean" ? raw.autoLaunch : defaults.autoLaunch,
    };
  } catch {
    return defaults;
  }
}

function writeDesktopPrefs(patch) {
  const prev = readDesktopPrefs();
  const nextBehavior =
    patch?.closeBehavior === "ask" || patch?.closeBehavior === "tray" || patch?.closeBehavior === "quit"
      ? patch.closeBehavior
      : typeof patch?.closeToTray === "boolean"
        ? patch.closeToTray
          ? "tray"
          : "quit"
        : prev.closeBehavior;
  const next = {
    closeBehavior: nextBehavior,
    closeToTray: nextBehavior !== "quit",
    autoLaunch: typeof patch?.autoLaunch === "boolean" ? patch.autoLaunch : prev.autoLaunch,
  };
  fs.mkdirSync(BASE_USER_DATA_DIR, { recursive: true });
  const tmp = `${DESKTOP_PREFS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf-8");
  fs.renameSync(tmp, DESKTOP_PREFS_FILE);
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
    if (!fs.existsSync(STORAGE_CONFIG_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(STORAGE_CONFIG_FILE, "utf-8"));
    if (raw && typeof raw.customDataDir === "string" && raw.customDataDir.trim()) {
      return path.resolve(raw.customDataDir.trim());
    }
  } catch {
    // ignore malformed storage-config.json
  }
  return null;
}

function writeCustomDataDir(customDir) {
  fs.mkdirSync(BASE_USER_DATA_DIR, { recursive: true });
  if (customDir && customDir.trim()) {
    const tmp = `${STORAGE_CONFIG_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ customDataDir: path.resolve(customDir.trim()) }, null, 2), "utf-8");
    fs.renameSync(tmp, STORAGE_CONFIG_FILE);
  } else {
    fs.rmSync(STORAGE_CONFIG_FILE, { force: true });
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
      defaultDataDir = DEFAULT_APP_DATA_DIR;
      const customDir = readCustomDataDir();
      if (customDir && isDirectoryWritable(customDir)) {
        dataDir = customDir;
        isCustomDataDir = path.resolve(customDir).toLowerCase() !== path.resolve(defaultDataDir).toLowerCase();
      } else {
        dataDir = DEFAULT_APP_DATA_DIR;
        fs.mkdirSync(dataDir, { recursive: true });
      }
    }
  }

  return {
    appPath,
    isPackaged,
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

function isSameAppOrigin(targetUrl) {
  if (!targetUrl || !appBaseUrl) return false;
  try {
    return new URL(targetUrl).origin === new URL(appBaseUrl).origin;
  } catch {
    return false;
  }
}

const BANNED_EXTERNAL_PROTOCOLS = new Set([
  "javascript:",
  "data:",
  "blob:",
  "file:",
  "vbscript:",
  "about:",
  "chrome:",
  "devtools:",
  "roamer:",
  "cmd:",
  "powershell:",
  "ms-msdt:",
  "search-ms:",
]);

function extractSchemeFromTemplate(raw) {
  if (typeof raw !== "string") return "";
  const m = /^([a-z][a-z0-9+.-]{1,31}:)\/\//i.exec(raw.trim());
  return m ? m[1].toLowerCase() : "";
}

function collectDeclaredExternalProtocols() {
  const allowed = new Set(["http:", "https:", "mailto:"]);
  try {
    const paths = resolveDesktopPaths();
    for (const root of [path.join(paths.distDir, "plugins"), path.join(paths.dataDir, "plugins")]) {
      if (!fs.existsSync(root)) continue;
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const manifestFile = path.join(root, entry.name, "manifest.json");
        if (!fs.existsSync(manifestFile)) continue;
        try {
          const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf-8"));
          const caps = manifest?.sourceCapabilities;
          if (!caps || typeof caps !== "object") continue;
          const add = (candidate) => {
            const scheme = extractSchemeFromTemplate(candidate);
            if (scheme && !BANNED_EXTERNAL_PROTOCOLS.has(scheme)) allowed.add(scheme);
          };
          add(caps.externalOpen?.schemeTemplate);
          if (Array.isArray(caps.deepLinkPrefixes)) {
            for (const prefix of caps.deepLinkPrefixes) add(prefix);
          }
          if (Array.isArray(caps.channels)) {
            for (const ch of caps.channels) add(ch?.externalCreateSchemeTemplate);
          }
        } catch {
          // ignore malformed plugin manifest
        }
      }
    }
  } catch {
    // fallback to core web protocols
  }
  return allowed;
}

function shouldOpenExternally(targetUrl) {
  if (typeof targetUrl !== "string" || !targetUrl.trim()) return false;
  if (isSameAppOrigin(targetUrl)) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(targetUrl.trim());
  } catch {
    return false;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (BANNED_EXTERNAL_PROTOCOLS.has(protocol)) return false;
  return collectDeclaredExternalProtocols().has(protocol);
}

function isTrustedIpcSender(event) {
  const frameUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || "";
  return isSameAppOrigin(frameUrl);
}

function startServerWorker(paths, preferredPort) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(pathToFileURL(paths.workerEntry), {
      workerData: {
        serverEntry: paths.serverEntry,
        clientDistDir: paths.clientDistDir,
        stdioEntryPath: paths.stdioEntryPath,
        dataDir: paths.dataDir,
        preferredPort,
        execPath: process.execPath,
        isPackaged: paths.isPackaged,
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
        runningTaskCount = Math.max(0, Number(msg.runningCount) || 0);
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
        runningTaskCount = Math.max(0, Number(msg.count) || 0);
        refreshTrayMenu();
      }
    });
    worker.on("error", onStartupError);
    worker.on("exit", onStartupExit);
    worker.on("error", (err) => {
      if (!settled || workerShuttingDown || serverWorker !== worker) return;
      serverWorker = null;
      const msg = err instanceof Error ? err.message : String(err);
      dialog.showErrorBox(`${PRODUCT.productName}后台服务异常`, msg);
    });
    worker.on("exit", (code) => {
      if (!settled || workerShuttingDown || serverWorker !== worker) return;
      serverWorker = null;
      if (code !== 0) {
        dialog.showErrorBox(`${PRODUCT.productName}后台服务意外退出`, `后台线程已退出 (code=${code})，请重启应用。`);
      }
    });
  });
}

async function stopServerWorker() {
  const worker = serverWorker;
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

function readPreferredDesktopPort(dataDir) {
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

async function ensureService() {
  if (serverWorker && appBaseUrl) {
    return { url: appBaseUrl, port: activePort };
  }
  if (serviceStartPromise) {
    return serviceStartPromise;
  }
  serviceStartPromise = (async () => {
    const paths = resolveDesktopPaths();
    process.env.ARCHIVE_DATA_DIR = paths.dataDir;
    process.env.ARCHIVE_CLIENT_DIR = paths.clientDistDir;
    const preferredPort = Number(
      process.env.PORT || process.env.WEB_DEV_PORT || readPreferredDesktopPort(paths.dataDir),
    );
    const started = await startServerWorker(paths, preferredPort);
    appBaseUrl = started.url;
    activePort = started.port;
    applyAutoLaunchSetting(readDesktopPrefs());
    refreshTrayMenu();
    return started;
  })();
  try {
    return await serviceStartPromise;
  } finally {
    serviceStartPromise = null;
  }
}

function createTrayIcon() {
  const paths = resolveDesktopPaths();
  const iconPath = path.join(paths.appPath, "desktop", "assets", "icon.png");
  let image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    return nativeImage.createEmpty();
  }
  if (process.platform === "win32") {
    image = image.resize({ width: 16, height: 16 });
  }
  return image;
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const statusLabel =
    runningTaskCount > 0
      ? `后台任务执行中 (${runningTaskCount})`
      : activePort
        ? `后台服务运行中 (端口 ${activePort})`
        : "后台服务准备中";
  tray.setToolTip(
    runningTaskCount > 0
      ? `${PRODUCT.productName}（${runningTaskCount} 个后台任务运行中）`
      : PRODUCT.productName,
  );
  const menu = Menu.buildFromTemplate([
    {
      label: "打开主界面",
      click: () => {
        void ensureWindow();
      },
    },
    {
      label: statusLabel,
      enabled: false,
    },
    { type: "separator" },
    {
      label: `退出${PRODUCT.productName}`,
      click: () => {
        void requestQuit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function ensureTray() {
  if (tray && !tray.isDestroyed()) {
    refreshTrayMenu();
    return tray;
  }
  tray = new Tray(createTrayIcon());
  tray.on("click", () => {
    void ensureWindow();
  });
  tray.on("double-click", () => {
    void ensureWindow();
  });
  refreshTrayMenu();
  return tray;
}

async function confirmProceedWithActiveTasks(actionLabel) {
  if (runningTaskCount <= 0) return true;
  const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const result = await dialog.showMessageBox(owner, {
    type: "warning",
    buttons: ["继续并中断任务", "取消"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: `${PRODUCT.productName}正在执行后台任务`,
    message: `当前有 ${runningTaskCount} 个本地 CLI 续跑或新建任务正在运行，${actionLabel}将中断这些任务。是否继续？`,
  });
  return result.response === 0;
}

async function requestQuit(options = {}) {
  if (isQuitting) return;
  if (!options.skipTaskConfirm) {
    const proceed = await confirmProceedWithActiveTasks("退出程序");
    if (!proceed) return;
  }
  isQuitting = true;
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  await stopServerWorker();
  app.quit();
}

async function ensureWindow() {
  await ensureService();
  ensureTray();
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }

  const paths = resolveDesktopPaths();
  const isWin = process.platform === "win32";
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 820,
    minHeight: 560,
    title: PRODUCT.productName,
    backgroundColor: "#f3f6f1",
    ...(isWin
      ? {
          titleBarStyle: "hidden",
          titleBarOverlay: {
            color: "#00000000",
            symbolColor: "#181d19",
            height: 56,
          },
        }
      : {}),
    paintWhenInitiallyHidden: true,
    autoHideMenuBar: true,
    show: false,
    icon: path.join(paths.appPath, "desktop", "assets", "icon.png"),
    webPreferences: {
      preload: path.join(paths.appPath, "desktop", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (shouldOpenExternally(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (shouldOpenExternally(url)) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });

  closePromptListenerReady = false;
  mainWindow.webContents.on("did-start-loading", () => {
    closePromptListenerReady = false;
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.on("close", (event) => {
    if (isQuitting || sessionEnding) return;
    const prefs = readDesktopPrefs();
    if (prefs.closeBehavior === "tray") {
      event.preventDefault();
      mainWindow?.hide();
      ensureTray();
      return;
    }
    if (prefs.closeBehavior === "quit") {
      event.preventDefault();
      void requestQuit();
      return;
    }
    event.preventDefault();
    if (!closePromptListenerReady) {
      mainWindow?.hide();
      ensureTray();
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.webContents.send("archive:close-requested", {
        runningTaskCount,
      });
    }
  });

  mainWindow.on("closed", () => {
    closePromptListenerReady = false;
    mainWindow = null;
  });

  await mainWindow.loadURL(appBaseUrl);
  return mainWindow;
}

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
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, opts)
    : await dialog.showOpenDialog(opts);
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
});

ipcMain.handle("archive:set-titlebar-overlay", (event, opts) => {
  if (!isTrustedIpcSender(event) || !mainWindow || process.platform !== "win32" || !opts || typeof opts !== "object") {
    return;
  }
  const color = typeof opts.color === "string" && /^#[0-9a-fA-F]{6}$/.test(opts.color)
    ? opts.color
    : null;
  const symbolColor =
    typeof opts.symbolColor === "string" && /^#[0-9a-fA-F]{6}$/.test(opts.symbolColor)
      ? opts.symbolColor
      : null;
  const rawHeight = typeof opts.height === "number" ? Math.round(opts.height) : 56;
  const height = Math.min(72, Math.max(40, rawHeight));
  if (!color || !symbolColor) return;
  try {
    mainWindow.setBackgroundColor(color);
    mainWindow.setTitleBarOverlay({ color: "#00000000", symbolColor, height });
  } catch {
    // ignore window teardown race
  }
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

  const proceed = await confirmProceedWithActiveTasks("切换数据目录并重启");
  if (!proceed) {
    return { ok: false, error: "已取消操作，后台任务仍在运行" };
  }
  isQuitting = true;
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  await stopServerWorker();
  for (const filename of ["meta.json", "sources.json", "mcp.json", "mailbox.json"]) {
    const srcFile = path.join(paths.dataDir, filename);
    const dstFile = path.join(nextDir, filename);
    if (fs.existsSync(srcFile) && !fs.existsSync(dstFile)) {
      fs.copyFileSync(srcFile, dstFile);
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

ipcMain.on("archive:close-listener-ready", (event, ready) => {
  if (!isTrustedIpcSender(event)) return;
  closePromptListenerReady = Boolean(ready);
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

ipcMain.handle("archive:resolve-close-prompt", async (event, payload) => {
  if (!isTrustedIpcSender(event) || !payload || typeof payload !== "object") return { ok: false };
  const action = payload.action;
  if (action !== "tray" && action !== "quit" && action !== "cancel") {
    return { ok: false };
  }
  if (action === "cancel") {
    return { ok: true };
  }
  if (payload.remember === true) {
    writeDesktopPrefs({ closeBehavior: action });
    refreshTrayMenu();
  }
  if (action === "tray") {
    mainWindow?.hide();
    ensureTray();
    return { ok: true };
  }
  setTimeout(() => {
    void requestQuit({ skipTaskConfirm: true });
  }, 10);
  return { ok: true };
});

ipcMain.handle("archive:open-external", async (event, targetUrl) => {
  if (!isTrustedIpcSender(event)) return { ok: false, error: "未授权的窗口来源" };
  if (typeof targetUrl !== "string" || !shouldOpenExternally(targetUrl)) {
    return { ok: false, error: "目标外部协议未在白名单中注册" };
  }
  try {
    await shell.openExternal(targetUrl.trim());
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "未能唤醒目标外部客户端，请确认已安装对应桌面软件",
    };
  }
});

ipcMain.handle("archive:restart-app", async (event) => {
  if (!isTrustedIpcSender(event)) return;
  const proceed = await confirmProceedWithActiveTasks("重启应用");
  if (!proceed) return;
  isQuitting = true;
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  await stopServerWorker();
  app.relaunch();
  app.exit(0);
});

app.on("second-instance", (_event, commandLine) => {
  if (hasTrayArg(commandLine)) return;
  void ensureWindow();
});

app.whenReady().then(async () => {
  try {
    await ensureService();
    ensureTray();
    if (!hasTrayArg(process.argv)) {
      await ensureWindow();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    dialog.showErrorBox(`${PRODUCT.productName}启动失败`, msg);
    isQuitting = true;
    await stopServerWorker();
    app.quit();
  }
});

let quitHandled = false;
app.on("before-quit", (event) => {
  if (quitHandled || !serverWorker) return;
  event.preventDefault();
  isQuitting = true;
  quitHandled = true;
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  void stopServerWorker().finally(() => {
    app.quit();
  });
});

app.on("session-end", () => {
  sessionEnding = true;
  isQuitting = true;
});

app.on("window-all-closed", () => {
  if (!isQuitting && readDesktopPrefs().closeBehavior !== "quit") {
    return;
  }
  if (process.platform !== "darwin") {
    app.quit();
  }
});
