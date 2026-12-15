import type http from "node:http";

export interface BrowserOriginCheck {
  ok: boolean;
  allowedOrigin?: string;
  reason?: string;
}

export interface LocalHttpGuardResult {
  ok: boolean;
  statusCode?: number;
  allowedOrigin?: string;
  error?: string;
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
      "Content-Type, Accept, Mcp-Session-Id, Last-Event-ID, X-Mcp-Transport",
    "Access-Control-Expose-Headers": "Mcp-Session-Id",
    ...extra,
  };
}

/**
 * 统一执行本机 HTTP 请求的安全边界校验（Host + Origin + Sec-Fetch-Site）。
 */
export function guardLocalHttpRequest(
  req: http.IncomingMessage,
): LocalHttpGuardResult {
  if (!isValidLocalHostHeader(req.headers.host)) {
    return {
      ok: false,
      statusCode: 403,
      error: "非法 Host 请求头，已触发本机 DNS Rebinding 防护",
    };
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
