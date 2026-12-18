import fs from "node:fs";
import path from "node:path";
import { getProductConfig } from "../shared/product";
import { resolveAppDataDir } from "./env";

export interface ArchiveRuntimeInfo {
  instanceId?: string;
  pid: number;
  bindAddress: string;
  port: number;
  url: string;
  mcpEndpoint: string;
  startedAt: string;
}

function runtimeFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), "runtime.json");
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | undefined)?.code === "EPERM";
  }
}

/**
 * 将当前运行中的会话漫游机端口与 MCP 端点写入 `<dataDir>/runtime.json`，供外部桥接进程自动发现。
 */
export function writeRuntimeInfo(
  dataDir: string,
  info: ArchiveRuntimeInfo,
): void {
  const target = runtimeFilePath(dataDir);
  const dir = path.dirname(target);
  const tmpPath = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(info, null, 2), "utf-8");
    fs.renameSync(tmpPath, target);
  } catch {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * 仅在 `runtime.json` 归属于当前进程时将其清理，防止误删新实例信息。
 */
export function removeRuntimeInfo(
  dataDir: string,
  expectedPid = process.pid,
  expectedInstanceId?: string,
): void {
  const target = runtimeFilePath(dataDir);
  try {
    if (!fs.existsSync(target)) return;
    const raw = fs.readFileSync(target, "utf-8");
    const parsed = JSON.parse(raw) as Partial<ArchiveRuntimeInfo>;
    if (!parsed || parsed.pid !== expectedPid) return;
    if (
      expectedInstanceId &&
      typeof parsed.instanceId === "string" &&
      parsed.instanceId !== expectedInstanceId
    ) {
      return;
    }
    fs.rmSync(target, { force: true });
  } catch {
    // ignore cleanup error
  }
}

/**
 * 解析 Windows 桌面端候选数据目录：优先读取 `<folderName>/storage-config.json` 中的自定义目录，随后回落到英文默认 data 目录。
 */
export function resolveWindowsDesktopDataDirs(
  appDataEnv: string,
  folderName = getProductConfig().dataFolderName,
): string[] {
  const safeFolder = path.basename(folderName.trim()) || "ChatRoamer";
  const baseDir = path.join(path.resolve(appDataEnv), safeFolder);
  const out: string[] = [];
  const cfgPath = path.join(baseDir, "storage-config.json");
  try {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf-8")) as { customDataDir?: unknown };
      if (typeof parsed.customDataDir === "string" && parsed.customDataDir.trim()) {
        out.push(path.resolve(parsed.customDataDir.trim()));
      }
    }
  } catch {
    // ignore invalid storage-config.json
  }
  out.push(path.join(baseDir, "data"), baseDir);
  return out;
}

/**
 * 按候选数据目录查找仍存活的主程序实例，返回其真实的 MCP HTTP 端点。
 */
export function discoverRunningMcpUrl(dataDirs?: string[]): string | null {
  const activeFolder = getProductConfig().dataFolderName;
  const hasExplicitDataDir = Boolean(process.env.ARCHIVE_DATA_DIR?.trim());
  const candidates =
    dataDirs && dataDirs.length > 0
      ? dataDirs
      : hasExplicitDataDir
        ? [resolveAppDataDir()]
        : [
            resolveAppDataDir(),
            ...(process.platform === "win32" && process.env.APPDATA
              ? [
                  ...resolveWindowsDesktopDataDirs(process.env.APPDATA, activeFolder),
                  ...(activeFolder !== "ChatRoamer"
                    ? resolveWindowsDesktopDataDirs(process.env.APPDATA, "ChatRoamer")
                    : []),
                ]
              : []),
          ];

  const seen = new Set<string>();
  for (const dir of candidates) {
    const resolvedDir = path.resolve(dir);
    if (seen.has(resolvedDir)) continue;
    seen.add(resolvedDir);
    const target = runtimeFilePath(resolvedDir);
    try {
      if (!fs.existsSync(target)) continue;
      const raw = fs.readFileSync(target, "utf-8");
      const parsed = JSON.parse(raw) as Partial<ArchiveRuntimeInfo>;
      if (
        parsed &&
        typeof parsed.pid === "number" &&
        isProcessAlive(parsed.pid) &&
        typeof parsed.mcpEndpoint === "string" &&
        parsed.mcpEndpoint.trim()
      ) {
        return parsed.mcpEndpoint.trim();
      }
    } catch {
      // ignore invalid or unreadable runtime.json
    }
  }
  return null;
}
