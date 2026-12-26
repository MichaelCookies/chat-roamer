import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { isPidAlive } from "../../core/mailbox-runs";

const execFileAsync = promisify(execFile);
const SAFE_CLIENT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export function resolveBridgeRegistryDir(dataDir: string): string {
  return path.join(path.resolve(dataDir), "bridges");
}

async function readProcessCommandLine(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`,
        ],
        { timeout: 3000, windowsHide: true },
      );
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }
  try {
    const procCmd = `/proc/${pid}/cmdline`;
    if (fs.existsSync(procCmd)) {
      return fs.readFileSync(procCmd, "utf8").replace(/\0+/g, " ").trim() || null;
    }
  } catch {
    // fallback to ps
  }
  try {
    const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "args="], {
      timeout: 2000,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function isVerifiedMcpBridgeCommandLine(cmdLine: string | null, client: string): boolean {
  if (!cmdLine) return false;
  const lower = cmdLine.toLowerCase();
  const hasBridgeScript =
    lower.includes("mcp-bridge.mjs") ||
    lower.includes("mcp.mjs") ||
    lower.includes("server/mcp.ts") ||
    lower.includes("server\\mcp.ts");
  if (!hasBridgeScript) return false;
  const targetFlag = `--client=${client.toLowerCase()}`;
  const spacedFlag = `--client ${client.toLowerCase()}`;
  return lower.includes(targetFlag) || lower.includes(spacedFlag);
}

/**
 * 精准回收指定客户端在 `<dataDir>/bridges/<client>-<pid>.json` 下登记的残留 `mcp-bridge` 子进程：
 * 必须先通过操作系统核验目标 PID 的真实命令行确为 `mcp-bridge.mjs / mcp.mjs` 且归属该客户端，
 * 绝不强杀宿主 IDE 主进程，也绝不因 PID 复用误杀无关进程。
 */
export async function cleanupClientBridgeProcesses(
  dataDir: string,
  client: string,
): Promise<{ terminatedPids: number[]; removedFiles: number }> {
  const normalizedClient = client.trim().toLowerCase();
  if (!SAFE_CLIENT_RE.test(normalizedClient)) {
    return { terminatedPids: [], removedFiles: 0 };
  }
  const dir = resolveBridgeRegistryDir(dataDir);
  if (!fs.existsSync(dir)) {
    return { terminatedPids: [], removedFiles: 0 };
  }

  const prefix = `${normalizedClient}-`;
  const terminatedPids: number[] = [];
  let removedFiles = 0;

  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return { terminatedPids: [], removedFiles: 0 };
  }

  for (const name of entries) {
    if (!name.toLowerCase().startsWith(prefix) || !name.endsWith(".json")) continue;
    const regPath = path.join(dir, name);
    let pid = 0;
    try {
      const parsed = JSON.parse(fs.readFileSync(regPath, "utf8")) as { pid?: unknown };
      pid = typeof parsed.pid === "number" ? parsed.pid : Number(parsed.pid);
    } catch {
      // malformed file -> remove below
    }

    if (Number.isInteger(pid) && pid > 1 && pid !== process.pid && isPidAlive(pid)) {
      const cmdLine = await readProcessCommandLine(pid);
      if (isVerifiedMcpBridgeCommandLine(cmdLine, normalizedClient)) {
        try {
          process.kill(pid);
          terminatedPids.push(pid);
        } catch {
          // process exited concurrently
        }
      }
    }

    try {
      fs.rmSync(regPath, { force: true });
      removedFiles += 1;
    } catch {
      // ignore concurrent unlink
    }
  }

  return { terminatedPids, removedFiles };
}
