import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 从工作区或数据目录 `.env.local` 加载未预先注入的环境变量（不覆盖显式传入的进程环境）。
 */
export function loadLocalEnv(cwd = process.cwd()): void {
  const productRaw = process.env.ROAMER_PRODUCT_JSON?.trim();
  if (productRaw) {
    try {
      (globalThis as Record<string, unknown>).__ROAMER_PRODUCT_RUNTIME__ = JSON.parse(productRaw);
    } catch {
      // 忽略无效的构建注入 JSON
    }
  }
  const candidates: string[] = [];
  const dataDirOverride = process.env.ARCHIVE_DATA_DIR?.trim();
  if (dataDirOverride) {
    candidates.push(path.join(path.resolve(dataDirOverride), ".env.local"));
  }
  candidates.push(path.join(cwd, ".env.local"));

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    try {
      const lines = fs.readFileSync(envPath, "utf-8").split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    } catch {
      // 忽略 .env.local 解析异常
    }
  }
}

/**
 * 解析本地状态存储目录（sources.json / meta.json），支持通过 `ARCHIVE_DATA_DIR` 注入供独立桌面入口使用。
 */
export function resolveAppDataDir(workspaceRoot = process.cwd()): string {
  const override = process.env.ARCHIVE_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(workspaceRoot, ".local");
}

/**
 * 解析前端静态产物目录，支持通过 `ARCHIVE_CLIENT_DIR` 注入，打包后自动相对入口目录定位。
 */
export function resolveClientDistDir(workspaceRoot = process.cwd()): string {
  const override = process.env.ARCHIVE_CLIENT_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (!import.meta.url.endsWith(".ts")) {
    const sibling = fileURLToPath(new URL("../client", import.meta.url));
    if (fs.existsSync(sibling)) return sibling;
  }
  const profileDefault = path.resolve(workspaceRoot, "build/default/dist/client");
  if (fs.existsSync(profileDefault)) return profileDefault;
  return path.resolve(workspaceRoot, "dist/client");
}

/**
 * 解析默认 stdio MCP 入口脚本路径，支持按构建产物自身相对位置寻址。
 */
export function resolveDefaultStdioEntryPath(workspaceRoot = process.cwd()): string {
  if (!import.meta.url.endsWith(".ts")) {
    const sibling = fileURLToPath(new URL("./mcp.mjs", import.meta.url));
    if (fs.existsSync(sibling)) return sibling;
  }
  const profileDefault = path.resolve(workspaceRoot, "build/default/dist/server/mcp.mjs");
  if (fs.existsSync(profileDefault)) return profileDefault;
  return path.resolve(workspaceRoot, "dist/server/mcp.mjs");
}
