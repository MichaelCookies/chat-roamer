import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const ROAMER_SCHEME = "roamer";
export const ROAMER_HOST = "app";
export const ROAMER_APP_ORIGIN_URL = "roamer://app";
export const DESKTOP_AUTH_HEADER = "x-roamer-desktop-token";

export const ROAMER_MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

const SAFE_FORWARDED_REQUEST_HEADERS = new Set([
  "accept",
  "accept-language",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "range",
]);

const SAFE_FORWARDED_RESPONSE_HEADERS = new Set([
  "cache-control",
  "content-disposition",
  "content-security-policy",
  "content-type",
  "etag",
  "last-modified",
  "x-content-type-options",
]);

/**
 * 严格校验 URL 是否属于受控桌面协议源 roamer://app。
 * 注意：Node WHATWG URL 对非特殊协议返回的 .origin 恒为字符串 "null"，
 * 严禁使用 urlA.origin === urlB.origin 进行同源比较。
 */
export function isCanonicalRoamerAppUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  return (
    parsed.protocol === "roamer:" &&
    parsed.hostname === "app" &&
    parsed.port === "" &&
    parsed.username === "" &&
    parsed.password === ""
  );
}

function isInsideRoot(rootDir, targetFile) {
  const rel = path.relative(rootDir, targetFile);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * 解析并安全读取 roamer://app 下的前端打包静态资源。
 * - 仅放行 GET / HEAD
 * - /api 与 /api/* 永不回退静态文件（严格 404）
 * - realpath 防目录穿越与符号链接越界
 * - 仅无扩展名且非 /assets/* 的前端路由回退至 index.html；缺失静态文件严格返回 404
 */
export async function resolveRoamerStaticAsset(clientDistDir, method, rawPathname) {
  const upperMethod = String(method || "GET").toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD") {
    return {
      status: 405,
      headers: {
        Allow: "GET, HEAD",
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
      bodyText: "Method Not Allowed",
    };
  }

  if (typeof rawPathname !== "string" || !rawPathname.startsWith("/")) {
    return {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: "Bad Request",
    };
  }

  if (rawPathname === "/api" || rawPathname.startsWith("/api/")) {
    return {
      status: 404,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: JSON.stringify({ error: "Not Found" }),
    };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: "Malformed URI",
    };
  }

  if (decoded.includes("\0") || decoded.includes("\\")) {
    return {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: "Forbidden",
    };
  }

  const segments = decoded.split("/").filter(Boolean);
  if (segments.some((seg) => seg === "..")) {
    return {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: "Forbidden",
    };
  }

  if (!clientDistDir || !fs.existsSync(clientDistDir)) {
    return {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: "Client Bundle Not Found",
    };
  }

  let realRoot;
  try {
    realRoot = await fs.promises.realpath(clientDistDir);
  } catch {
    return {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: "Client Bundle Not Found",
    };
  }

  const cleanRel = segments.join("/");
  const candidate = path.resolve(realRoot, cleanRel === "" ? "index.html" : cleanRel);
  if (!isInsideRoot(realRoot, candidate)) {
    return {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: "Forbidden",
    };
  }

  let targetFile = null;
  try {
    const stat = await fs.promises.stat(candidate);
    if (stat.isFile()) {
      targetFile = candidate;
    }
  } catch {
    targetFile = null;
  }

  if (!targetFile) {
    const hasExtension = path.posix.extname(cleanRel) !== "";
    const isAssetPath = cleanRel === "assets" || cleanRel.startsWith("assets/");
    if (hasExtension || isAssetPath) {
      return {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
        bodyText: "Not Found",
      };
    }
    const fallbackIndex = path.join(realRoot, "index.html");
    if (!fs.existsSync(fallbackIndex)) {
      return {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
        bodyText: "Not Found",
      };
    }
    targetFile = fallbackIndex;
  }

  let realFile;
  try {
    realFile = await fs.promises.realpath(targetFile);
  } catch {
    return {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: "Not Found",
    };
  }

  if (!isInsideRoot(realRoot, realFile)) {
    return {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      bodyText: "Forbidden",
    };
  }

  const ext = path.extname(realFile).toLowerCase();
  const mime = ROAMER_MIME_TYPES[ext] || "application/octet-stream";
  const cacheControl =
    cleanRel.startsWith("assets/") && ext !== ".html"
      ? "public, max-age=31536000, immutable"
      : ext === ".html"
        ? "no-cache, no-store, must-revalidate"
        : "public, max-age=3600";

  const headers = {
    "Content-Type": mime,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
  };

  if (upperMethod === "HEAD") {
    return {
      status: 200,
      headers,
      body: Buffer.alloc(0),
      filePath: realFile,
    };
  }

  const body = await fs.promises.readFile(realFile);
  return {
    status: 200,
    headers,
    body,
    filePath: realFile,
  };
}

/**
 * 构造主进程代发 roamer://app/api/* 到本机 127.0.0.1 服务时的净化请求头。
 */
export function buildProxiedApiHeaders(incomingHeaders, desktopAuthToken) {
  const out = {};
  if (incomingHeaders && typeof incomingHeaders === "object") {
    for (const [rawKey, rawVal] of Object.entries(incomingHeaders)) {
      const key = String(rawKey).toLowerCase();
      if (!SAFE_FORWARDED_REQUEST_HEADERS.has(key)) continue;
      if (typeof rawVal === "string" && rawVal.trim()) {
        out[key] = rawVal;
      }
    }
  }
  if (typeof desktopAuthToken === "string" && desktopAuthToken) {
    out[DESKTOP_AUTH_HEADER] = desktopAuthToken;
  }
  return out;
}

/**
 * 过滤本机 127.0.0.1 服务响应头，避免透传无关跨域或连接级首部。
 */
export function filterProxiedResponseHeaders(upstreamHeaders) {
  const out = {};
  if (!upstreamHeaders || typeof upstreamHeaders.forEach !== "function") {
    return out;
  }
  upstreamHeaders.forEach((value, key) => {
    const lower = String(key).toLowerCase();
    if (SAFE_FORWARDED_RESPONSE_HEADERS.has(lower) && typeof value === "string") {
      out[lower] = value;
    }
  });
  return out;
}

const SAFE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const DYNAMIC_CREATE_CHANNEL_RE = /^archive-viewer-create-channel:([a-z0-9][a-z0-9._-]{0,63})$/i;
const DYNAMIC_INCLUDE_CLI_RE = /^chat-roamer\.includeCli\.([a-z0-9][a-z0-9._-]{0,63})$/i;

const LEGACY_TO_CANONICAL_KEY = {
  "aistudio-archive.reading-progress": "chat-roamer.reading-progress",
  "aistudio-archive.variant": "chat-roamer.variant",
  "aistudio-archive.theme": "chat-roamer.theme",
  "aistudio-archive.motion": "chat-roamer.motion",
  "aistudio-archive.reading-size": "chat-roamer.reading-size",
};

function sanitizeReadingProgressJson(raw) {
  if (typeof raw !== "string" || raw.length > 256 * 1024) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const clean = {};
  let count = 0;
  for (const [key, entry] of Object.entries(parsed)) {
    if (count >= 600) break;
    if (
      !key ||
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      key.length > 240 ||
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry)
    ) {
      continue;
    }
    const updatedAt = Number(entry.updatedAt);
    if (!Number.isFinite(updatedAt) || updatedAt <= 0) continue;
    const item = { updatedAt };
    if (typeof entry.source === "string" && SAFE_ID_RE.test(entry.source)) {
      item.source = entry.source;
    }
    if (entry.messageId === null || (typeof entry.messageId === "string" && entry.messageId.length <= 200)) {
      item.messageId = entry.messageId;
    }
    if (typeof entry.index === "number" && Number.isInteger(entry.index) && entry.index >= 0) {
      item.index = entry.index;
    }
    if (typeof entry.ratio === "number" && Number.isFinite(entry.ratio) && entry.ratio >= 0 && entry.ratio <= 1) {
      item.ratio = entry.ratio;
    }
    clean[key] = item;
    count += 1;
  }
  return Object.keys(clean).length > 0 ? JSON.stringify(clean) : null;
}

function sanitizeModelPrefMapJson(raw) {
  if (typeof raw !== "string" || raw.length > 32 * 1024) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const clean = {};
  let count = 0;
  for (const [key, val] of Object.entries(parsed)) {
    if (count >= 250) break;
    if (
      !key ||
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      key.length > 200 ||
      !val ||
      typeof val !== "object" ||
      Array.isArray(val)
    ) {
      continue;
    }
    const nextEntry = {};
    if (typeof val.model === "string" && val.model.trim() && val.model.length <= 128) {
      nextEntry.model = val.model.trim();
    }
    if (typeof val.effort === "string" && val.effort.trim() && val.effort.length <= 32) {
      nextEntry.effort = val.effort.trim();
    }
    if (Object.keys(nextEntry).length > 0) {
      clean[key] = nextEntry;
      count += 1;
    }
  }
  return Object.keys(clean).length > 0 ? JSON.stringify(clean) : null;
}

function validateScalarPreference(canonicalKey, rawValue) {
  if (typeof rawValue !== "string" || rawValue.length > 256) return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  switch (canonicalKey) {
    case "chat-roamer.variant":
      return trimmed === "light" || trimmed === "dark" || trimmed === "auto" ? trimmed : null;
    case "chat-roamer.surface-style":
    case "chat-roamer.theme":
      return SAFE_ID_RE.test(trimmed) ? trimmed : null;
    case "chat-roamer.motion":
      return ["expressive", "standard", "reduced", "full", "off"].includes(trimmed) ? trimmed : null;
    case "chat-roamer.reading-size":
      return trimmed === "compact" || trimmed === "comfortable" || trimmed === "spacious" ? trimmed : null;
    case "chat-roamer.entry-position":
      return trimmed === "last" || trimmed === "bottom" || trimmed === "top" ? trimmed : null;
    case "chat-roamer.user-markdown":
    case "chat-roamer.show-raw-model-names":
      return trimmed === "0" || trimmed === "1" || trimmed === "true" || trimmed === "false" ? trimmed : null;
    case "chat-roamer.overviewLimit": {
      const n = Number(trimmed);
      return Number.isInteger(n) && n >= 0 && n <= 2000 ? String(n) : null;
    }
    case "archive-viewer-create-ws-mode":
      return trimmed === "bound" || trimmed === "scratch" ? trimmed : null;
    default:
      break;
  }

  if (DYNAMIC_CREATE_CHANNEL_RE.test(canonicalKey)) {
    return SAFE_ID_RE.test(trimmed) ? trimmed : null;
  }
  if (DYNAMIC_INCLUDE_CLI_RE.test(canonicalKey)) {
    return trimmed === "0" || trimmed === "1" || trimmed === "true" || trimmed === "false" ? trimmed : null;
  }
  return null;
}

/**
 * 按严格白名单清洗并规范化从旧版 http://127.0.0.1:<port> 读取的 localStorage 键值对：
 * - 显式拦截 chat-roamer.theme-snapshot、未知键名与畸形数据
 * - 自动将早期 aistudio-archive.* 键归并到 chat-roamer.*（若新键已存在则优先保留新键）
 * - 绝不覆盖目标 roamer://app 源中已经存在的键（existingTargetKeys）
 */
export function sanitizeMigratedLocalStorage(rawEntries, existingTargetKeys = new Set()) {
  const result = {};
  if (!rawEntries || typeof rawEntries !== "object" || Array.isArray(rawEntries)) {
    return result;
  }
  const existingSet =
    existingTargetKeys instanceof Set
      ? existingTargetKeys
      : new Set(Array.isArray(existingTargetKeys) ? existingTargetKeys : []);

  const entries = Object.entries(rawEntries);
  // 第一遍先处理标准新键，第二遍再回退迁移历史遗留键，确保新键优先
  const ordered = [
    ...entries.filter(([k]) => !Object.prototype.hasOwnProperty.call(LEGACY_TO_CANONICAL_KEY, k)),
    ...entries.filter(([k]) => Object.prototype.hasOwnProperty.call(LEGACY_TO_CANONICAL_KEY, k)),
  ];

  let acceptedCount = 0;
  for (const [rawKey, rawVal] of ordered) {
    if (acceptedCount >= 64) break;
    if (
      typeof rawKey !== "string" ||
      rawKey === "__proto__" ||
      rawKey === "constructor" ||
      rawKey === "prototype" ||
      rawKey === "chat-roamer.theme-snapshot"
    ) {
      continue;
    }
    const canonicalKey = Object.prototype.hasOwnProperty.call(LEGACY_TO_CANONICAL_KEY, rawKey)
      ? LEGACY_TO_CANONICAL_KEY[rawKey]
      : rawKey;

    if (existingSet.has(canonicalKey) || Object.prototype.hasOwnProperty.call(result, canonicalKey)) {
      continue;
    }

    let cleanVal = null;
    if (canonicalKey === "chat-roamer.reading-progress") {
      cleanVal = sanitizeReadingProgressJson(rawVal);
    } else if (
      canonicalKey === "chat-roamer.create-model-prefs" ||
      canonicalKey === "chat-roamer.conv-model-prefs"
    ) {
      cleanVal = sanitizeModelPrefMapJson(rawVal);
    } else {
      cleanVal = validateScalarPreference(canonicalKey, rawVal);
    }

    if (typeof cleanVal === "string") {
      result[canonicalKey] = cleanVal;
      acceptedCount += 1;
    }
  }

  return result;
}

/**
 * 规范化桌面端偏好文件（desktop-prefs.json）：
 * 仅当用户在 v1.3+ 弹窗中勾选「记住本次选择」或在设置页显式更改过关闭行为（closeBehaviorConfigured === true）时，
 * 才采用持久化的 "tray" / "quit"；旧版遗留的 { closeToTray: true } 或自动迁移写盘记录一律回到 "ask"，
 * 确保老用户升级后点关闭按钮能正常看到关闭确认弹窗。
 */
export function normalizeDesktopPrefsRecord(raw) {
  const defaults = {
    closeBehavior: "ask",
    closeBehaviorConfigured: false,
    closeToTray: true,
    autoLaunch: false,
    localStorageMigrated: false,
    receivePrerelease: null,
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return defaults;
  }
  const explicitConfigured = raw.closeBehaviorConfigured === true;
  const rawBehavior = raw.closeBehavior;
  const closeBehavior =
    explicitConfigured && (rawBehavior === "ask" || rawBehavior === "tray" || rawBehavior === "quit")
      ? rawBehavior
      : "ask";
  return {
    closeBehavior,
    closeBehaviorConfigured: explicitConfigured,
    closeToTray: closeBehavior !== "quit",
    autoLaunch: typeof raw.autoLaunch === "boolean" ? raw.autoLaunch : defaults.autoLaunch,
    localStorageMigrated: Boolean(raw.localStorageMigrated),
    receivePrerelease: typeof raw.receivePrerelease === "boolean" ? raw.receivePrerelease : null,
  };
}

/**
 * 合并桌面端偏好更新补丁：
 * 只有显式修改 closeBehavior / closeToTray 时才将 closeBehaviorConfigured 置为 true；
 * 仅写入 localStorageMigrated、autoLaunch 或 receivePrerelease 时绝不静默锁死关闭行为。
 */
export function mergeDesktopPrefsPatch(prevRecord, patch) {
  const prev = normalizeDesktopPrefsRecord(prevRecord);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return prev;
  }
  const hasExplicitBehavior =
    patch.closeBehavior === "ask" || patch.closeBehavior === "tray" || patch.closeBehavior === "quit";
  const hasExplicitLegacyBool = !hasExplicitBehavior && typeof patch.closeToTray === "boolean";
  const nextBehavior = hasExplicitBehavior
    ? patch.closeBehavior
    : hasExplicitLegacyBool
      ? patch.closeToTray
        ? "tray"
        : "quit"
      : prev.closeBehavior;
  const nextConfigured =
    typeof patch.closeBehaviorConfigured === "boolean"
      ? patch.closeBehaviorConfigured
      : hasExplicitBehavior || hasExplicitLegacyBool
        ? true
        : prev.closeBehaviorConfigured;
  const effectiveBehavior = nextConfigured ? nextBehavior : "ask";
  return {
    closeBehavior: effectiveBehavior,
    closeBehaviorConfigured: nextConfigured,
    closeToTray: effectiveBehavior !== "quit",
    autoLaunch: typeof patch.autoLaunch === "boolean" ? patch.autoLaunch : prev.autoLaunch,
    localStorageMigrated:
      typeof patch.localStorageMigrated === "boolean"
        ? patch.localStorageMigrated
        : prev.localStorageMigrated,
    receivePrerelease:
      typeof patch.receivePrerelease === "boolean"
        ? patch.receivePrerelease
        : patch.receivePrerelease === null
          ? null
          : prev.receivePrerelease,
  };
}

/**
 * 仅在主框架发生真正的跨文档导航/重载（isMainFrame && !isInPlace）时重置关闭监听就绪标记；
 * Vue Router 页内路由跳转（history.pushState / replaceState）及子框架导航绝不误清 closePromptListenerReady。
 */
export function shouldResetCloseListenerOnNavigation(nav) {
  if (!nav || typeof nav !== "object") return false;
  return Boolean(nav.isMainFrame) && !Boolean(nav.isInPlace);
}

const WINDOWS_RESERVED_BASENAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * 将对话标题清洗为跨平台安全的默认 PDF 文件名（始终以 .pdf 结尾）。
 */
export function sanitizeExportPdfFilename(rawTitle, fallbackBase = "conversation") {
  const input = typeof rawTitle === "string" ? rawTitle : "";
  let base = input
    .replace(/\.pdf$/i, "")
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 120)
    .trim()
    .replace(/[. ]+$/g, "");
  if (!base || WINDOWS_RESERVED_BASENAME_RE.test(base)) {
    base = fallbackBase;
  }
  return `${base}.pdf`;
}

/**
 * 渲染层不可用时的兜底文案（仅在窗口彻底崩溃或未挂载时使用，禁止暴露后端黑话）。
 */
export function formatActiveTaskConfirmFallback(action, runningTaskCount) {
  const count = Math.max(1, Math.floor(Number(runningTaskCount) || 0));
  const title = `仍有 ${count} 个任务正在后台执行`;
  switch (action) {
    case "update":
      return {
        title,
        message: "立即重启安装更新会中断正在运行的助手任务，建议等任务完成后再重启。",
        confirmLabel: "中断并重启",
        cancelLabel: "稍后再重启",
      };
    case "restart":
      return {
        title,
        message: "现在重启会直接中断正在运行的助手任务，建议等任务完成后再操作。",
        confirmLabel: "中断并重启",
        cancelLabel: "暂不重启",
      };
    case "switch-data-dir":
      return {
        title,
        message: "切换数据目录需要重启应用，现在继续会直接中断正在运行的助手任务。",
        confirmLabel: "中断并切换",
        cancelLabel: "暂不切换",
      };
    case "quit":
    default:
      return {
        title,
        message: "现在退出会直接中断正在运行的助手任务，未落盘的进度可能丢失。",
        confirmLabel: "中断并退出",
        cancelLabel: "暂不退出",
      };
  }
}

/**
 * Electron 主进程活跃任务二次确认协调器：
 * 统一负责唤起主窗口、等待渲染层监听就绪、请求/应答配对与崩溃防死锁回收。
 */
export function createActiveTaskConfirmCoordinator() {
  let listenerReady = false;
  let pending = null;
  const readyWaiters = new Set();

  function notifyReadyWaiters() {
    for (const waiter of readyWaiters) {
      waiter();
    }
    readyWaiters.clear();
  }

  function cancelPending() {
    if (!pending) return;
    const current = pending;
    pending = null;
    current.resolve(false);
  }

  function setListenerReady(ready) {
    const next = Boolean(ready);
    listenerReady = next;
    if (next) {
      notifyReadyWaiters();
    } else {
      cancelPending();
    }
  }

  function waitForListenerReady(timeoutMs = 5000) {
    if (listenerReady) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        readyWaiters.delete(onReady);
        resolve(ok);
      };
      const onReady = () => done(true);
      const timer = setTimeout(() => done(listenerReady), Math.max(0, Number(timeoutMs) || 0));
      readyWaiters.add(onReady);
    });
  }

  function resolveReply(requestId, proceed) {
    if (!pending || !requestId || pending.requestId !== requestId) {
      return false;
    }
    const current = pending;
    pending = null;
    current.resolve(Boolean(proceed));
    return true;
  }

  async function requestConfirm(options) {
    const count = Math.max(0, Math.floor(Number(options?.runningTaskCount) || 0));
    if (count <= 0) return true;

    const action = options?.action || "quit";
    cancelPending();

    if (typeof options?.ensureVisibleWindow === "function") {
      try {
        await options.ensureVisibleWindow();
      } catch {
        // 交由下方就绪检测决定是否回退
      }
    }

    const ready = await waitForListenerReady(options?.waitTimeoutMs ?? 5000);
    if (!ready || typeof options?.sendToRenderer !== "function") {
      if (typeof options?.fallbackConfirm === "function") {
        return Boolean(await options.fallbackConfirm(action, count));
      }
      return false;
    }

    const requestId = crypto.randomUUID();
    return await new Promise((resolve) => {
      pending = { requestId, resolve };
      try {
        const dispatched = options.sendToRenderer({
          requestId,
          action,
          runningTaskCount: count,
        });
        if (dispatched === false) {
          cancelPending();
        }
      } catch {
        cancelPending();
      }
    });
  }

  return {
    isListenerReady: () => listenerReady,
    hasPending: () => Boolean(pending),
    setListenerReady,
    cancelPending,
    resolveReply,
    requestConfirm,
  };
}
