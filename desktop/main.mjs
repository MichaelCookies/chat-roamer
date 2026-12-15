import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";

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
let serverWorker = null;
let workerShuttingDown = false;
let appBaseUrl = "";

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

function shouldOpenExternally(targetUrl) {
  if (!targetUrl) return false;
  if (isSameAppOrigin(targetUrl)) {
    return false;
  }
  return /^(https?:|codex:|mailto:)/i.test(targetUrl);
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

async function createMainWindow() {
  const paths = resolveDesktopPaths();
  process.env.ARCHIVE_DATA_DIR = paths.dataDir;
  process.env.ARCHIVE_CLIENT_DIR = paths.clientDistDir;

  const preferredPort = Number(
    process.env.PORT || process.env.WEB_DEV_PORT || readPreferredDesktopPort(paths.dataDir),
  );
  const started = await startServerWorker(paths, preferredPort);
  appBaseUrl = started.url;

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

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(appBaseUrl);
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

ipcMain.handle("archive:restart-app", async (event) => {
  if (!isTrustedIpcSender(event)) return;
  await stopServerWorker();
  app.relaunch();
  app.exit(0);
});

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();
});

app.whenReady().then(async () => {
  try {
    await createMainWindow();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    dialog.showErrorBox(`${PRODUCT.productName}启动失败`, msg);
    await stopServerWorker();
    app.quit();
  }
});

let quitHandled = false;
app.on("before-quit", (event) => {
  if (quitHandled || !serverWorker) return;
  event.preventDefault();
  quitHandled = true;
  void stopServerWorker().finally(() => {
    app.quit();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
