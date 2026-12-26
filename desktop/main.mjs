import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, protocol, session, shell, Tray } from "electron";
import {
  createDesktopStorageRuntime,
  createLegacyLocalStorageMigrator,
  createServerWorkerController,
  hasTrayArg,
  loadDesktopProductConfig,
  readPreferredDesktopPort,
  registerDesktopStorageAndTrayIpc,
  setupDesktopUpdater,
} from "./desktop-runtime.mjs";
import {
  buildProxiedApiHeaders,
  createActiveTaskConfirmCoordinator,
  filterProxiedResponseHeaders,
  formatActiveTaskConfirmFallback,
  isCanonicalRoamerAppUrl,
  resolveRoamerStaticAsset,
  ROAMER_APP_ORIGIN_URL,
  ROAMER_SCHEME,
  sanitizeExportPdfFilename,
  shouldResetCloseListenerOnNavigation,
} from "./roamer-protocol.mjs";

const PRODUCT = loadDesktopProductConfig(app);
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
let appBaseUrl = `${ROAMER_APP_ORIGIN_URL}/`;
let activePort = 0;
let activeDesktopToken = "";
let roamerProtocolRegistered = false;
let localStorageMigrationSeedActive = false;
const pendingPdfDocs = new Map();
let runningTaskCount = 0;
let tray = null;
let isQuitting = false;
let sessionEnding = false;
let serviceStartPromise = null;
let updaterController = null;
const activeTaskConfirmCoordinator = createActiveTaskConfirmCoordinator();

const storage = createDesktopStorageRuntime({
  app,
  baseUserDataDir: BASE_USER_DATA_DIR,
  defaultAppDataDir: DEFAULT_APP_DATA_DIR,
  storageConfigFile: STORAGE_CONFIG_FILE,
  desktopPrefsFile: DESKTOP_PREFS_FILE,
});
const {
  readDesktopPrefs,
  writeDesktopPrefs,
  applyAutoLaunchSetting,
  resolveDesktopPaths,
} = storage;

const migrateLegacyLocalStorageIfNeeded = createLegacyLocalStorageMigrator({
  BrowserWindow,
  session,
  baseUserDataDir: BASE_USER_DATA_DIR,
  readDesktopPrefs,
  writeDesktopPrefs,
  setMigrationSeedActive: (active) => {
    localStorageMigrationSeedActive = active;
  },
});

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

const workerController = createServerWorkerController({
  dialog,
  productName: PRODUCT.productName,
  onReady: ({ token, runningCount }) => {
    activeDesktopToken = token;
    runningTaskCount = runningCount;
  },
  onTaskCount: (count) => {
    runningTaskCount = count;
    refreshTrayMenu();
  },
  onUnexpectedDrop: () => {
    activeDesktopToken = "";
  },
});
const { hasActiveWorker, startServerWorker, stopServerWorker } = workerController;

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

async function ensureService() {
  if (hasActiveWorker() && activePort > 0 && activeDesktopToken) {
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

registerDesktopStorageAndTrayIpc({
  app,
  dialog,
  ipcMain,
  shell,
  isTrustedIpcSender,
  getMainWindow: () => mainWindow,
  storage,
  getActiveServiceAuth: () => ({ port: activePort, token: activeDesktopToken }),
  ensureService,
  confirmProceedWithActiveTasks,
  prepareForDataDirSwitchAndStopWorker: async () => {
    isQuitting = true;
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
    await stopServerWorker();
  },
  refreshTrayMenu,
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
  updaterController = await setupDesktopUpdater({
    app,
    ipcMain,
    product: PRODUCT,
    importMetaUrl: import.meta.url,
    isTrustedIpcSender,
    storage,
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
  if (quitHandled || !hasActiveWorker()) return;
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
