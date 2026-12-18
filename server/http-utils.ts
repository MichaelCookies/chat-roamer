import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

export const MIME_TYPES: Record<string, string> = {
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
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

export function isSameHostOrigin(
  req: http.IncomingMessage,
  allowedOrigin?: string,
): boolean {
  const host = req.headers.host?.trim().toLowerCase();
  if (!host || !allowedOrigin) return false;
  try {
    const parsed = new URL(allowedOrigin);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.host.toLowerCase() === host
    );
  } catch {
    return false;
  }
}

export function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = 1024 * 1024,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("请求体过大"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
        resolve(
          parsed && typeof parsed === "object"
            ? (parsed as Record<string, unknown>)
            : {},
        );
      } catch {
        reject(new Error("JSON 请求体格式无效"));
      }
    });
    req.on("error", reject);
  });
}

export async function tryServeStatic(
  clientDistDir: string,
  reqPath: string,
  res: http.ServerResponse,
): Promise<boolean> {
  if (!fs.existsSync(clientDistDir)) return false;

  let cleanRel: string;
  try {
    cleanRel = decodeURIComponent(reqPath).replace(/^\/+/, "");
  } catch {
    return false;
  }
  if (cleanRel.includes("\0")) return false;
  const inside = (root: string, file: string) => {
    const rel = path.relative(root, file);
    return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  const candidate = path.resolve(
    clientDistDir,
    cleanRel === "" ? "index.html" : cleanRel,
  );
  if (!inside(clientDistDir, candidate)) {
    return false;
  }

  let target = candidate;
  try {
    const stat = await fs.promises.stat(target);
    if (stat.isDirectory()) {
      target = path.join(target, "index.html");
    }
  } catch {
    target = path.join(clientDistDir, "index.html");
  }

  try {
    const [realRoot, realFile] = await Promise.all([
      fs.promises.realpath(clientDistDir),
      fs.promises.realpath(target),
    ]);
    if (!inside(realRoot, realFile)) return false;
    const ext = path.extname(target).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    const cacheControl = reqPath.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : ext === ".html"
        ? "no-cache, no-store, must-revalidate"
        : "public, max-age=3600";
    const data = await fs.promises.readFile(realFile);
    res.writeHead(200, {
      "Content-Type": mime,
      "Cache-Control": cacheControl,
      "X-Frame-Options": "DENY",
    });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}
