import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, protocol, session, shell, Tray } from "electron";
import {
  buildProxiedApiHeaders,
  createActiveTaskConfirmCoordinator,
  filterProxiedResponseHeaders,
  formatActiveTaskConfirmFallback,
  isCanonicalRoamerAppUrl,
  mergeDesktopPrefsPatch,
  normalizeDesktopPrefsRecord,
  resolveRoamerStaticAsset,
  ROAMER_APP_ORIGIN_URL,
  ROAMER_SCHEME,
  sanitizeExportPdfFilename,
  sanitizeMigratedLocalStorage,
  shouldResetCloseListenerOnNavigation,
} from "./roamer-protocol.mjs";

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

protocol.registerSchemesAsPrivileged([
  {
    scheme: ROAMER_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

app.commandLine.appendSwitch("enable-smooth-scrolling");
app.commandLine.appendSwitch(
  "enable-features",
  "WindowsScrollingPersonality,PercentBasedScrolling,OverlayScrollbar",
);

let mainWindow = null;
let closePromptListenerReady = false;
let serverWorker = null;
let workerShuttingDown = false;
let appBaseUrl = `${ROAMER_APP_ORIGIN_URL}/`;
let activePort = 0;
let activeDesktopToken = "";
let roamerProtocolRegistered = false;
let localStorageMigrationSeedActive = false;
const pendingPdfDocs = new Map();
let localStorageMigrationPromise = null;
let runningTaskCount = 0;
let tray = null;
let isQuitting = false;
let sessionEnding = false;
let serviceStartPromise = null;
let updaterController = null;
const activeTaskConfirmCoordinator = createActiveTaskConfirmCoordinator();

function hasTrayArg(argv) {
  return Array.isArray(argv) && argv.some((arg) => arg === "--tray" || arg === "--background");
}

function readDesktopPrefs() {
  try {
    if (!fs.existsSync(DESKTOP_PREFS_FILE)) return normalizeDesktopPrefsRecord(null);
    const raw = JSON.parse(fs.readFileSync(DESKTOP_PREFS_FILE, "utf-8"));
    return normalizeDesktopPrefsRecord(raw);
  } catch {
    return normalizeDesktopPrefsRecord(null);
  }
}

function writeDesktopPrefs(patch) {
  const prev = readDesktopPrefs();
  const next = mergeDesktopPrefsPatch(prev, patch);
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
  if (isCanonicalRoamerAppUrl(targetUrl)) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(targetUrl.trim());
  } catch {
    return false;
  }
  const protocolName = parsed.protocol.toLowerCase();
  if (BANNED_EXTERNAL_PROTOCOLS.has(protocolName)) return false;
  return collectDeclaredExternalProtocols().has(protocolName);
}

function isTrustedIpcSender(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event?.sender !== mainWindow.webContents) return false;
  const mainFrame = mainWindow.webContents.mainFrame;
  if (event?.senderFrame && mainFrame && event.senderFrame !== mainFrame) {
    const sameRouting =
      typeof event.senderFrame.routingId === "number" &&
      event.senderFrame.routingId === mainFrame.routingId &&
      event.senderFrame.processId === mainFrame.processId;
    if (!sameRouting) return false;
  }
  const frameUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || "";
  return isCanonicalRoamerAppUrl(frameUrl);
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
        activeDesktopToken = generationToken;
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
      activeDesktopToken = "";
      const msg = err instanceof Error ? err.message : String(err);
      dialog.showErrorBox(`${PRODUCT.productName}后台服务异常`, msg);
    });
    worker.on("exit", (code) => {
      if (!settled || workerShuttingDown || serverWorker !== worker) return;
      serverWorker = null;
      activeDesktopToken = "";
      if (code !== 0) {
        dialog.showErrorBox(`${PRODUCT.productName}后台服务意外退出`, `后台线程已退出 (code=${code})，请重启应用。`);
      }
    });
  });
}

async function stopServerWorker() {
  const worker = serverWorker;
  activeDesktopToken = "";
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

function registerRoamerProtocolHandler() {
  if (roamerProtocolRegistered) return;
  roamerProtocolRegistered = true;
  protocol.handle(ROAMER_SCHEME, async (request) => {
    if (!isCanonicalRoamerAppUrl(request.url)) {
      return new Response("Not Found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    const url = new URL(request.url);
    if (localStorageMigrationSeedActive && url.pathname === "/__roamer_ls_seed__") {
      return new Response("<!doctype html><meta charset=\"utf-8\"><title></title>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    if (url.pathname.startsWith("/__roamer_pdf_doc__/")) {
      const token = url.pathname.slice("/__roamer_pdf_doc__/".length);
      const entry = pendingPdfDocs.get(token);
      pendingPdfDocs.delete(token);
      if (!entry || entry.expiresAt < Date.now()) {
        return new Response("Not Found", {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
      return new Response(entry.html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'self' data: blob:; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:;",
        },
      });
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/hooks/claim") {
        return new Response(JSON.stringify({ error: "Forbidden" }), {
          status: 403,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
      const reqOrigin = request.headers.get("origin");
      if (reqOrigin && reqOrigin !== ROAMER_APP_ORIGIN_URL) {
        return new Response(JSON.stringify({ error: "拒绝跨源访问桌面内部接口" }), {
          status: 403,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
      if (!activePort || !activeDesktopToken) {
        await ensureService();
      }
      const incoming = {};
      request.headers.forEach((value, key) => {
        incoming[key] = value;
      });
      const headers = buildProxiedApiHeaders(incoming, activeDesktopToken);
      const upperMethod = String(request.method || "GET").toUpperCase();
      let bodyBuf;
      if (upperMethod !== "GET" && upperMethod !== "HEAD") {
        const rawBuf = await request.arrayBuffer();
        if (rawBuf.byteLength > 0) {
          bodyBuf = Buffer.from(rawBuf);
        }
      }
      try {
        const upstream = await fetch(`http://127.0.0.1:${activePort}${url.pathname}${url.search}`, {
          method: upperMethod,
          headers,
          body: bodyBuf,
        });
        const respHeaders = filterProxiedResponseHeaders(upstream.headers);
        const respBuf = await upstream.arrayBuffer();
        return new Response(respBuf, {
          status: upstream.status,
          headers: respHeaders,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "本地后台服务连接失败";
        return new Response(JSON.stringify({ error: msg }), {
          status: 502,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
    }

    const paths = resolveDesktopPaths();
    const asset = await resolveRoamerStaticAsset(paths.clientDistDir, request.method, url.pathname);
    return new Response(asset.body ?? asset.bodyText ?? "", {
      status: asset.status,
      headers: asset.headers,
    });
  });
}

async function migrateLegacyLocalStorageIfNeeded(preferredPort) {
  const prefs = readDesktopPrefs();
  if (prefs.localStorageMigrated) return;
  const levelDbDir = path.join(BASE_USER_DATA_DIR, "Local Storage", "leveldb");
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
              return new Response("<!doctype html><meta charset=\"utf-8\"><title></title>", {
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
            localStorageMigrationSeedActive = true;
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
      // 迁移异常时回退默认本地偏好并标记结束，避免阻塞主窗口冷启动
      writeDesktopPrefs({ localStorageMigrated: true });
    } finally {
      localStorageMigrationSeedActive = false;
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
}

async function ensureService() {
  if (serverWorker && activePort > 0 && activeDesktopToken) {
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
    appBaseUrl = `${ROAMER_APP_ORIGIN_URL}/`;
    activePort = started.port;
    applyAutoLaunchSetting(readDesktopPrefs());
    refreshTrayMenu();
    return { url: appBaseUrl, port: activePort };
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

async function confirmProceedWithActiveTasks(action = "quit") {
  if (runningTaskCount <= 0) return true;
  return await activeTaskConfirmCoordinator.requestConfirm({
    action,
    runningTaskCount,
    ensureVisibleWindow: async () => {
      await ensureWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    },
    sendToRenderer: (payload) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      mainWindow.webContents.send("archive:active-task-confirm-requested", payload);
      return true;
    },
    fallbackConfirm: async (fallbackAction, count) => {
      const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const copy = formatActiveTaskConfirmFallback(fallbackAction, count);
      const result = await dialog.showMessageBox(owner, {
        type: "warning",
        buttons: [copy.confirmLabel, copy.cancelLabel],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: copy.title,
        message: copy.message,
      });
      return result.response === 0;
    },
  });
}

async function requestQuit(options = {}) {
  if (isQuitting) return;
  if (!options.skipTaskConfirm) {
    const proceed = await confirmProceedWithActiveTasks("quit");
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
  const preferredPort = Number(
    process.env.PORT || process.env.WEB_DEV_PORT || readPreferredDesktopPort(paths.dataDir),
  );
  await migrateLegacyLocalStorageIfNeeded(preferredPort);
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
  activeTaskConfirmCoordinator.setListenerReady(false);
  mainWindow.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (shouldResetCloseListenerOnNavigation({ isMainFrame, isInPlace })) {
      closePromptListenerReady = false;
      activeTaskConfirmCoordinator.setListenerReady(false);
    }
  });
  mainWindow.webContents.on("render-process-gone", () => {
    closePromptListenerReady = false;
    activeTaskConfirmCoordinator.setListenerReady(false);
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
    activeTaskConfirmCoordinator.setListenerReady(false);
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
    if (!activePort || !activeDesktopToken) {
      await ensureService();
    }
    const headers = buildProxiedApiHeaders({}, activeDesktopToken);
    const [srcRes, pkgRes] = await Promise.all([
      fetch(`http://127.0.0.1:${activePort}/api/sources`, { headers }),
      fetch(`http://127.0.0.1:${activePort}/api/plugins`, { headers }),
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
  isQuitting = true;
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  await stopServerWorker();
  for (const filename of [
    "meta.json",
    "sources.json",
    "mcp.json",
    "mailbox.json",
    "preferences.json",
    "usage-stats.json",
    "plugins-registry.json",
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

ipcMain.on("archive:close-listener-ready", (event, ready) => {
  if (!isTrustedIpcSender(event)) return;
  closePromptListenerReady = Boolean(ready);
});

ipcMain.on("archive:active-task-confirm-listener-ready", (event, ready) => {
  if (!isTrustedIpcSender(event)) return;
  activeTaskConfirmCoordinator.setListenerReady(Boolean(ready));
});

ipcMain.handle("archive:resolve-active-task-confirm", (event, payload) => {
  if (!isTrustedIpcSender(event) || !payload || typeof payload !== "object") {
    return { ok: false };
  }
  const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
  const ok = activeTaskConfirmCoordinator.resolveReply(requestId, Boolean(payload.proceed));
  return { ok };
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

let lastPdfExportDir = "";
let lastExportedPdfPath = "";

function resolveDefaultPdfExportDir() {
  if (lastPdfExportDir && fs.existsSync(lastPdfExportDir)) {
    return lastPdfExportDir;
  }
  for (const key of ["downloads", "documents", "desktop"]) {
    try {
      const dir = app.getPath(key);
      if (dir && fs.existsSync(dir)) return dir;
    } catch {
      // ignore missing OS directory
    }
  }
  return app.getPath("home");
}

ipcMain.handle("archive:export-pdf", async (event, payload) => {
  if (!isTrustedIpcSender(event) || !mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, error: "未授权的窗口来源" };
  }
  const docHtml = typeof payload?.html === "string" ? payload.html : "";
  if (!docHtml.trim() || docHtml.length > 40 * 1024 * 1024) {
    return { ok: false, error: "导出文档内容无效或超出体积上限" };
  }
  const safeName = sanitizeExportPdfFilename(payload?.suggestedFilename || payload?.title);
  const defaultDir = resolveDefaultPdfExportDir();
  const pick = await dialog.showSaveDialog(mainWindow, {
    title: "导出为 PDF",
    defaultPath: path.join(defaultDir, safeName),
    filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
  });
  if (pick.canceled || !pick.filePath) {
    return { ok: false, canceled: true };
  }
  const finalPath = /\.pdf$/i.test(pick.filePath) ? pick.filePath : `${pick.filePath}.pdf`;
  lastPdfExportDir = path.dirname(finalPath);

  const token = crypto.randomUUID();
  pendingPdfDocs.set(token, { html: docHtml, expiresAt: Date.now() + 30_000 });
  const printWin = new BrowserWindow({
    width: 900,
    height: 1200,
    show: false,
    backgroundColor: "#ffffff",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      javascript: false,
    },
  });

  try {
    await printWin.loadURL(`${ROAMER_APP_ORIGIN_URL}/__roamer_pdf_doc__/${token}`);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const pdfBuffer = await printWin.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: "A4",
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate:
        '<div style="width:100%;font-size:9px;color:#6b7280;text-align:right;padding-right:14mm;font-family:system-ui,sans-serif;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    await fs.promises.writeFile(finalPath, pdfBuffer);
    lastExportedPdfPath = finalPath;
    return {
      ok: true,
      filePath: finalPath,
      filename: path.basename(finalPath),
    };
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
    if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
      return {
        ok: false,
        error: "写入 PDF 失败：目标文件正被其他程序（如 WPS 或 PDF 阅读器）占用，请关闭后重试。",
      };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : "导出 PDF 失败",
    };
  } finally {
    pendingPdfDocs.delete(token);
    if (!printWin.isDestroyed()) {
      printWin.destroy();
    }
  }
});

ipcMain.handle("archive:reveal-last-pdf", (event) => {
  if (!isTrustedIpcSender(event)) return { ok: false, error: "未授权的窗口来源" };
  if (!lastExportedPdfPath || !fs.existsSync(lastExportedPdfPath)) {
    return { ok: false, error: "导出的 PDF 文件不存在" };
  }
  shell.showItemInFolder(lastExportedPdfPath);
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

ipcMain.handle("archive:notify-unfocused", (event, payload) => {
  if (!isTrustedIpcSender(event)) return { ok: false, shown: false };
  const title = typeof payload?.title === "string" ? payload.title.trim().slice(0, 80) : "";
  const body = typeof payload?.body === "string" ? payload.body.trim().slice(0, 200) : "";
  if (!title || !body || !Notification.isSupported()) {
    return { ok: false, shown: false };
  }
  const winFocused =
    Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused());
  if (winFocused) {
    return { ok: true, shown: false };
  }
  try {
    const notice = new Notification({ title, body, silent: false });
    notice.on("click", () => {
      void ensureWindow();
    });
    notice.show();
    return { ok: true, shown: true };
  } catch {
    return { ok: false, shown: false };
  }
});

ipcMain.handle("archive:restart-app", async (event) => {
  if (!isTrustedIpcSender(event)) return;
  const proceed = await confirmProceedWithActiveTasks("restart");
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

async function initDesktopUpdaterIfBuilt() {
  if (!PRODUCT.update) return;
  const paths = resolveDesktopPaths();
  const candidates = [
    path.join(paths.distDir, "desktop", "updater.cjs"),
    path.join(paths.appPath, "dist", "desktop", "updater.cjs"),
  ];
  const updaterBundle = candidates.find((p) => fs.existsSync(p));
  if (!updaterBundle) return;

  try {
    const requireFromMain = createRequire(import.meta.url);
    const mod = requireFromMain(updaterBundle);
    const factory =
      mod?.createDesktopUpdaterController ?? mod?.default?.createDesktopUpdaterController;
    if (typeof factory !== "function") return;

    updaterController = factory({
      updateConfig: PRODUCT.update,
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      getReceivePrereleasePref: () => readDesktopPrefs().receivePrerelease,
      setReceivePrereleasePref: (value) => {
        writeDesktopPrefs({ receivePrerelease: Boolean(value) });
      },
      onStateChange: (nextState) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("archive:update-state", nextState);
        }
      },
      beforeQuitAndInstall: async () => {
        const proceed = await confirmProceedWithActiveTasks("update");
        if (!proceed) return false;
        isQuitting = true;
        quitHandled = true;
        if (tray && !tray.isDestroyed()) {
          tray.destroy();
          tray = null;
        }
        await stopServerWorker();
        return true;
      },
    });

    ipcMain.handle("archive:update-get-state", (event) => {
      if (!isTrustedIpcSender(event) || !updaterController) return null;
      return updaterController.getState();
    });
    ipcMain.handle("archive:update-check", async (event) => {
      if (!isTrustedIpcSender(event) || !updaterController) {
        return { ok: false, message: "更新服务不可用" };
      }
      return await updaterController.checkForUpdates({ silent: false });
    });
    ipcMain.handle("archive:update-download", async (event) => {
      if (!isTrustedIpcSender(event) || !updaterController) {
        return { ok: false, message: "更新服务不可用" };
      }
      return await updaterController.downloadUpdate();
    });
    ipcMain.handle("archive:update-install", async (event) => {
      if (!isTrustedIpcSender(event) || !updaterController) {
        return { ok: false, message: "更新服务不可用" };
      }
      return await updaterController.installNow();
    });
    ipcMain.handle("archive:update-set-prerelease", async (event, enabled) => {
      if (!isTrustedIpcSender(event) || !updaterController) {
        return { ok: false, message: "更新服务不可用" };
      }
      return await updaterController.setReceivePrerelease(Boolean(enabled));
    });

    updaterController.scheduleStartupCheck(5000);
  } catch (err) {
    console.error("[updater] failed to initialize desktop updater:", err);
  }
}

app.on("second-instance", (_event, commandLine) => {
  if (hasTrayArg(commandLine)) return;
  void ensureWindow();
});

app.whenReady().then(async () => {
  try {
    registerRoamerProtocolHandler();
    await ensureService();
    await initDesktopUpdaterIfBuilt();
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
  updaterController?.dispose();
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
