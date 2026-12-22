import crypto from "node:crypto";
import type http from "node:http";

export const DESKTOP_AUTH_HEADER = "x-roamer-desktop-token";

export interface BrowserOriginCheck {
  ok: boolean;
  allowedOrigin?: string;
  reason?: string;
}

export interface LocalHttpGuardResult {
  ok: boolean;
  statusCode?: number;
  allowedOrigin?: string;
  desktopAuthenticated?: boolean;
  error?: string;
}

export interface LocalHttpGuardOptions {
  pathname?: string;
  method?: string;
  desktopAuthToken?: string;
}

/**
 * 恒定时间校验桌面主进程与后台服务线程共享的每代随机内存鉴权密钥。
 */
export function verifyDesktopAuthToken(
  actualHeader: string | string[] | undefined,
  expectedToken: string | undefined,
): boolean {
  if (typeof expectedToken !== "string" || expectedToken.length < 32) {
    return false;
  }
  const actual = Array.isArray(actualHeader) ? actualHeader[0] : actualHeader;
  if (typeof actual !== "string" || !actual) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedToken, "utf-8");
  const actualBuf = Buffer.from(actual, "utf-8");
  if (expectedBuf.byteLength !== actualBuf.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function isAllowedUnauthenticatedDesktopLoopbackEndpoint(
  req: http.IncomingMessage,
  method: string,
  pathname: string,
): boolean {
  if (
    pathname === "/mcp" ||
    pathname === "/mcp/sse" ||
    pathname === "/mcp/messages"
  ) {
    return true;
  }
  if (method === "GET" && pathname === "/healthz") {
    return true;
  }
  if (
    method === "POST" &&
    pathname === "/api/hooks/claim" &&
    req.headers["x-archive-hook-bridge"] === "1"
  ) {
    return true;
  }
  return false;
}

/**
 * 判断主机名是否为本机回环地址（仅允许 127.0.0.1 / localhost / ::1）。
 */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "localhost" ||
    normalized === "::1"
  );
}

/**
 * 校验 HTTP Host 请求头是否指向本机回环地址，阻断 DNS Rebinding 攻击。
 */
export function isValidLocalHostHeader(
  hostHeader: string | undefined,
): boolean {
  if (!hostHeader) return true;
  const trimmed = hostHeader.trim();
  if (!trimmed || /[\\/?#@\s]/.test(trimmed)) return false;
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (parsed.username !== "" || parsed.password !== "") {
      return false;
    }
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * 校验浏览器发起请求时的 Origin 与 Sec-Fetch-Site，禁止外部网页跨站访问本机接口。
 */
export function validateBrowserOrigin(
  req: http.IncomingMessage,
): BrowserOriginCheck {
  const secFetchSite = String(
    req.headers["sec-fetch-site"] || "",
  ).toLowerCase();
  if (secFetchSite === "cross-site") {
    return {
      ok: false,
      reason: "拒绝跨站请求 (Sec-Fetch-Site: cross-site)",
    };
  }

  const origin = req.headers.origin;
  if (origin === undefined) {
    return { ok: true };
  }
  if (typeof origin !== "string" || !origin.trim()) {
    return { ok: false, reason: "拒绝空 Origin 请求" };
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return { ok: false, reason: `非法 Origin 请求头: ${origin}` };
  }

  if (
    (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") ||
    !isLoopbackHostname(parsedOrigin.hostname)
  ) {
    return { ok: false, reason: `拒绝跨源访问: ${origin}` };
  }

  const hostHeader = req.headers.host?.trim();
  if (hostHeader) {
    try {
      const parsedHost = new URL(`http://${hostHeader}`);
      if (parsedHost.port) {
        const originPort =
          parsedOrigin.port ||
          (parsedOrigin.protocol === "https:" ? "443" : "80");
        const webDevPort = String(process.env.WEB_DEV_PORT || "18180");
        if (originPort !== parsedHost.port && originPort !== webDevPort) {
          return { ok: false, reason: `拒绝跨端口跨源访问: ${origin}` };
        }
      }
    } catch {
      return { ok: false, reason: "非法 Host 请求头" };
    }
  }

  return { ok: true, allowedOrigin: origin };
}

/**
 * 构造本机回环专用的严格 CORS 响应头（仅当存在已验证回环 Origin 时返回）。
 */
export function buildLoopbackCorsHeaders(
  allowedOrigin?: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  if (!allowedOrigin) {
    return { ...extra };
  }
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Accept, Mcp-Session-Id, Last-Event-ID, MCP-Protocol-Version, X-Mcp-Transport, X-Mcp-Client",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
    ...extra,
  };
}

/**
 * 统一执行本机 HTTP 请求的安全边界校验（Host + 桌面每代内存密钥 / Origin + Sec-Fetch-Site）。
 */
export function guardLocalHttpRequest(
  req: http.IncomingMessage,
  options: LocalHttpGuardOptions = {},
): LocalHttpGuardResult {
  if (!isValidLocalHostHeader(req.headers.host)) {
    return {
      ok: false,
      statusCode: 403,
      error: "非法 Host 请求头，已触发本机 DNS Rebinding 防护",
    };
  }

  if (options.desktopAuthToken) {
    if (
      verifyDesktopAuthToken(
        req.headers[DESKTOP_AUTH_HEADER],
        options.desktopAuthToken,
      )
    ) {
      return {
        ok: true,
        desktopAuthenticated: true,
      };
    }
    if (
      req.headers.origin !== undefined ||
      req.headers["sec-fetch-site"] !== undefined
    ) {
      return {
        ok: false,
        statusCode: 403,
        error: "桌面安全协议模式下拒绝网页跨源直连请求",
      };
    }
    const method = (options.method || req.method || "GET").toUpperCase();
    const pathname = options.pathname || "/";
    if (!isAllowedUnauthenticatedDesktopLoopbackEndpoint(req, method, pathname)) {
      return {
        ok: false,
        statusCode: 403,
        error: "桌面安全协议模式下拒绝未授权的本机端口直连访问",
      };
    }
    return { ok: true };
  }

  const originCheck = validateBrowserOrigin(req);
  if (!originCheck.ok) {
    return {
      ok: false,
      statusCode: 403,
      error: originCheck.reason || "拒绝跨源请求",
    };
  }
  return {
    ok: true,
    allowedOrigin: originCheck.allowedOrigin,
  };
}
