import { spawn } from "node:child_process";
import fs from "node:fs";
import type http from "node:http";
import type { ThemeInstaller } from "../../core/theme-installer";
import type { ThemePackLoader } from "../../core/theme-loader";
import { isSameHostOrigin, readJsonBody, sendJson } from "../http-utils";
import type { LocalHttpGuardResult } from "../security";

export interface ThemeRouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  pathname: string;
  guard: LocalHttpGuardResult;
  themeLoader?: ThemePackLoader;
  themeInstaller?: ThemeInstaller;
}

const MAX_IMPORT_BODY_BYTES = 2 * 1024 * 1024;

function openDirectoryInShell(dirPath: string): void {
  if (process.platform === "win32") {
    const child = spawn("explorer.exe", [dirPath], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    child.unref();
    return;
  }
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(cmd, [dirPath], { detached: true, stdio: "ignore" });
  child.unref();
}

export async function handleThemeRoutes(ctx: ThemeRouteContext): Promise<boolean> {
  const { req, res, method, pathname, guard, themeLoader, themeInstaller } = ctx;
  if (!themeLoader) return false;

  if (method === "GET" && pathname === "/api/themes") {
    sendJson(res, 200, themeLoader.loadAll());
    return true;
  }

  if (method === "GET" && pathname === "/api/themes/default.zip") {
    const archive = themeLoader.defaultArchive();
    if (!archive) {
      sendJson(res, 404, { error: "当前发行版未附带默认主题包" });
      return true;
    }
    const data = fs.readFileSync(archive.file);
    res.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${archive.id}.zip"`,
      "Content-Length": String(data.byteLength),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    });
    res.end(data);
    return true;
  }

  const previewMatch = pathname.match(/^\/api\/themes\/([^/]+)\/preview\.png$/);
  if (method === "GET" && previewMatch) {
    const packId = decodeURIComponent(previewMatch[1]);
    const png = themeLoader.readPreviewPng(packId);
    if (!png) {
      sendJson(res, 404, { error: "未找到主题预览图" });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": String(png.byteLength),
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
    });
    res.end(png);
    return true;
  }

  if (!pathname.startsWith("/api/themes")) return false;

  if (!guard.desktopAuthenticated && guard.allowedOrigin && !isSameHostOrigin(req, guard.allowedOrigin)) {
    sendJson(res, 403, { error: "仅允许同源管理主题包" });
    return true;
  }

  if (method === "POST" && pathname === "/api/themes/import" && themeInstaller) {
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      sendJson(res, 415, { error: "需要 JSON 请求" });
      return true;
    }
    try {
      const body = await readJsonBody(req, MAX_IMPORT_BODY_BYTES);
      const filename = typeof body.filename === "string" ? body.filename.trim() : "";
      const contentBase64 =
        typeof body.contentBase64 === "string" ? body.contentBase64.trim() : "";
      if (!filename || !contentBase64) {
        throw new Error("请提供主题文件名与文件内容");
      }
      const rawBuf = Buffer.from(contentBase64, "base64");
      const importedPackId = themeInstaller.importBuffer(filename, rawBuf);
      sendJson(res, 200, { importedPackId, ...themeLoader.loadAll() });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/themes/import-dir" && themeInstaller) {
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      sendJson(res, 415, { error: "需要 JSON 请求" });
      return true;
    }
    try {
      const body = await readJsonBody(req);
      const dirPath = typeof body.dirPath === "string" ? body.dirPath.trim() : "";
      const importedPackId = themeInstaller.importDirectory(dirPath);
      sendJson(res, 200, { importedPackId, ...themeLoader.loadAll() });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/themes/open-dir") {
    try {
      const body = await readJsonBody(req);
      fs.mkdirSync(themeLoader.dataThemesDir, { recursive: true });
      if (body.openInExplorer !== false) {
        openDirectoryInShell(themeLoader.dataThemesDir);
      }
      sendJson(res, 200, { ok: true, themesDir: themeLoader.dataThemesDir });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  const deleteMatch = pathname.match(/^\/api\/themes\/([^/]+)$/);
  if (method === "DELETE" && deleteMatch && themeInstaller) {
    try {
      const packId = decodeURIComponent(deleteMatch[1]);
      themeInstaller.removePack(packId);
      sendJson(res, 200, { removedPackId: packId, ...themeLoader.loadAll() });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  return false;
}
