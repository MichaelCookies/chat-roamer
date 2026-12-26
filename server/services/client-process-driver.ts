import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { BANNED_CLIENT_PROCESS_NAMES } from "../../core/plugin-manifest";
import type {
  ClientProcessInfo,
  ProcessProbeErrorCode,
  ProcessProbeSnapshot,
} from "../../shared/types";
export interface ClientProcessDriver {
  listByNames(names: string[]): Promise<ClientProcessInfo[]>;
  probeSnapshot?(names: string[]): Promise<ProcessProbeSnapshot>;
  resolveExecutablePaths?(pids: number[]): Promise<Map<number, string>>;
  requestGracefulClose(pids: number[]): Promise<void>;
  forceKill(pids: number[]): Promise<void>;
  forceKillAppDir?(appDir: string): Promise<void>;
  launchExecutable(executablePath: string): Promise<boolean>;
  launchProtocol(uri: string): Promise<boolean>;
}

const execFileAsync = promisify(execFile);

export const BANNED_LAUNCH_SCHEMES = new Set([
  "javascript",
  "data",
  "blob",
  "file",
  "vbscript",
  "about",
  "chrome",
  "devtools",
  "roamer",
  "cmd",
  "powershell",
  "ms-msdt",
  "search-ms",
]);

export function normalizeProcessStem(name: string): string {
  return name.trim().toLowerCase().replace(/\.exe$/i, "");
}

export function sanitizeWhitelistNames(
  names: string[] | undefined,
  platform: NodeJS.Platform,
): string[] {
  if (!Array.isArray(names) || names.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const valid =
      platform === "win32"
        ? /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\.exe$/i.test(trimmed)
        : /^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,63}$/.test(trimmed);
    if (!valid) continue;
    if (BANNED_CLIENT_PROCESS_NAMES.has(normalizeProcessStem(trimmed))) continue;
    const key = platform === "win32" ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function isWindowsAppsPath(exePath: string): boolean {
  return /[\\/]windowsapps[\\/]/i.test(exePath);
}

/**
 * 校验目录是否为具体的第三方客户端专属安装目录（排除根目录、系统目录、Program Files / Programs 父目录及自身所在目录），
 * 防止强杀目录树时误伤无关系统或宿主机进程。
 */
export function isSafeAppInstallDir(dirPath: string, platform: NodeJS.Platform = process.platform): boolean {
  const trimmed = dirPath.trim();
  if (!trimmed || /[\u0000-\u001f]/.test(trimmed)) return false;
  const resolved = path.resolve(trimmed);
  if (platform === "win32") {
    if (isWindowsAppsPath(resolved)) return false;
    const norm = resolved.replace(/[\\/]+$/, "").toLowerCase();
    const parts = norm.split(/[\\/]+/).filter(Boolean);
    if (parts.length < 3) return false;
    const selfDir = path.dirname(path.resolve(process.execPath)).replace(/[\\/]+$/, "").toLowerCase();
    if (norm === selfDir || selfDir.startsWith(`${norm}\\`)) return false;
    const blocked = new Set([
      "c:\\windows",
      "c:\\windows\\system32",
      "c:\\program files",
      "c:\\program files (x86)",
      "c:\\programdata",
      os.homedir().replace(/[\\/]+$/, "").toLowerCase(),
      path.join(os.homedir(), "AppData").toLowerCase(),
      path.join(os.homedir(), "AppData", "Local").toLowerCase(),
      path.join(os.homedir(), "AppData", "Local", "Programs").toLowerCase(),
      path.join(os.homedir(), "AppData", "Roaming").toLowerCase(),
    ]);
    if (blocked.has(norm)) return false;
    return true;
  }
  const norm = resolved.replace(/\/+$/, "");
  const parts = norm.split("/").filter(Boolean);
  if (parts.length < 2) return false;
  const selfDir = path.dirname(path.resolve(process.execPath)).replace(/\/+$/, "");
  if (norm === selfDir || selfDir.startsWith(`${norm}/`)) return false;
  return !new Set(["/usr", "/usr/bin", "/usr/local", "/usr/local/bin", "/bin", "/opt", os.homedir()]).has(norm);
}

export function filterSafePids(pids: number[]): number[] {
  const selfPid = process.pid;
  const parentPid = process.ppid;
  const out: number[] = [];
  const seen = new Set<number>();
  for (const pid of pids) {
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    if (pid === selfPid || pid === parentPid) continue;
    if (seen.has(pid)) continue;
    seen.add(pid);
    out.push(pid);
  }
  return out;
}

export function parseWindowsCimProcessJson(
  stdout: string,
  allowedNames: string[],
): ClientProcessInfo[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const allowedLower = new Set(allowedNames.map((n) => n.toLowerCase()));
  const selfPid = process.pid;
  const parentPid = process.ppid;
  const result: ClientProcessInfo[] = [];
  const seenPids = new Set<number>();
  for (const entry of items) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const pid = Number(rec.ProcessId);
    const name = typeof rec.Name === "string" ? rec.Name.trim() : "";
    const executablePath =
      typeof rec.ExecutablePath === "string" && rec.ExecutablePath.trim()
        ? rec.ExecutablePath.trim()
        : undefined;
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === selfPid || pid === parentPid) {
      continue;
    }
    if (!name || !allowedLower.has(name.toLowerCase())) continue;
    if (BANNED_CLIENT_PROCESS_NAMES.has(normalizeProcessStem(name))) continue;
    if (seenPids.has(pid)) continue;
    seenPids.add(pid);
    result.push({ pid, name, executablePath });
  }
  return result;
}

export function parseWindowsTasklistCsv(
  stdout: string,
  allowedNames: string[],
): ClientProcessInfo[] {
  const allowedLower = new Set(allowedNames.map((n) => n.toLowerCase()));
  const selfPid = process.pid;
  const parentPid = process.ppid;
  const result: ClientProcessInfo[] = [];
  const seenPids = new Set<number>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('"')) continue;
    const match = /^"([^"]+)","(\d+)"/.exec(line);
    if (!match) continue;
    const name = match[1].trim();
    const pid = Number(match[2]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === selfPid || pid === parentPid) {
      continue;
    }
    if (!name || !allowedLower.has(name.toLowerCase())) continue;
    if (BANNED_CLIENT_PROCESS_NAMES.has(normalizeProcessStem(name))) continue;
    if (seenPids.has(pid)) continue;
    seenPids.add(pid);
    result.push({ pid, name });
  }
  return result;
}

export function classifyProbeError(err: unknown): ProcessProbeErrorCode {
  if (err && typeof err === "object") {
    const rec = err as { killed?: boolean; code?: string | number; message?: string };
    const msg = String(rec.message || "").toLowerCase();
    if (rec.killed || rec.code === "ETIMEDOUT" || msg.includes("timed out") || msg.includes("timeout")) {
      return "timeout";
    }
    if (rec.code === "EACCES" || rec.code === "EPERM" || msg.includes("access is denied")) {
      return "access_denied";
    }
  }
  return "query_failed";
}

export function createNoopClientProcessDriver(): ClientProcessDriver {
  return {
    async listByNames() {
      return [];
    },
    async probeSnapshot() {
      return {
        state: "stopped",
        processes: [],
        observedAt: Date.now(),
        durationMs: 0,
      };
    },
    async requestGracefulClose() {},
    async forceKill() {},
    async launchExecutable() {
      return false;
    },
    async launchProtocol() {
      return false;
    },
  };
}

export function createSystemClientProcessDriver(
  platform: NodeJS.Platform = process.platform,
): ClientProcessDriver {
  const probeBatchInternal = async (names: string[]): Promise<ProcessProbeSnapshot> => {
    const started = Date.now();
    const safeNames = sanitizeWhitelistNames(names, platform);
    if (safeNames.length === 0) {
      return { state: "stopped", processes: [], observedAt: started, durationMs: 0 };
    }
    if (platform === "win32") {
      try {
        const { stdout } = await execFileAsync("tasklist.exe", ["/FO", "CSV", "/NH"], {
          timeout: 3500,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
        });
        const processes = parseWindowsTasklistCsv(stdout, safeNames);
        return {
          state: processes.length > 0 ? "running" : "stopped",
          processes,
          observedAt: Date.now(),
          durationMs: Date.now() - started,
        };
      } catch (err) {
        return {
          state: "unknown",
          processes: [],
          observedAt: Date.now(),
          durationMs: Date.now() - started,
          errorCode: classifyProbeError(err),
        };
      }
    }

    try {
      const { stdout } = await execFileAsync("ps", ["-eo", "pid=,comm="], {
        timeout: 3500,
      });
      const allowed = new Set(safeNames.map((n) => n.toLowerCase()));
      const result: ClientProcessInfo[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
        if (!match) continue;
        const pid = Number(match[1]);
        const comm = match[2].trim();
        const base = comm.split("/").pop() || comm;
        if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || pid === process.ppid) {
          continue;
        }
        if (!allowed.has(base.toLowerCase())) continue;
        if (BANNED_CLIENT_PROCESS_NAMES.has(normalizeProcessStem(base))) continue;
        result.push({ pid, name: base });
      }
      return {
        state: result.length > 0 ? "running" : "stopped",
        processes: result,
        observedAt: Date.now(),
        durationMs: Date.now() - started,
      };
    } catch (err) {
      return {
        state: "unknown",
        processes: [],
        observedAt: Date.now(),
        durationMs: Date.now() - started,
        errorCode: classifyProbeError(err),
      };
    }
  };

  return {
    probeSnapshot: probeBatchInternal,

    async listByNames(names: string[]): Promise<ClientProcessInfo[]> {
      const snap = await probeBatchInternal(names);
      return snap.processes;
    },

    async resolveExecutablePaths(pids: number[]): Promise<Map<number, string>> {
      const safePids = filterSafePids(pids);
      const out = new Map<number, string>();
      if (safePids.length === 0 || platform !== "win32") return out;
      try {
        const script = [
          "$raw = $env:ROAMER_RESOLVE_PIDS",
          "if (-not $raw) { exit 0 }",
          "$ids = @($raw | ConvertFrom-Json | ForEach-Object { [int]$_ })",
          "$procs = @(Get-CimInstance Win32_Process | Where-Object { $ids -contains [int]$_.ProcessId } | Select-Object ProcessId, Name, ExecutablePath)",
          "if ($procs.Count -gt 0) { $procs | ConvertTo-Json -Compress }",
        ].join("; ");
        const { stdout } = await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          {
            timeout: 4500,
            windowsHide: true,
            env: { ...process.env, ROAMER_RESOLVE_PIDS: JSON.stringify(safePids) },
          },
        );
        const trimmed = stdout.trim();
        if (!trimmed) return out;
        const parsed = JSON.parse(trimmed) as unknown;
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const pid = Number(rec.ProcessId);
          const exe = typeof rec.ExecutablePath === "string" ? rec.ExecutablePath.trim() : "";
          if (Number.isSafeInteger(pid) && pid > 0 && exe) {
            out.set(pid, exe);
          }
        }
      } catch {
        // ignore fallback path resolution failure
      }
      return out;
    },

    async requestGracefulClose(pids: number[]): Promise<void> {
      const safePids = filterSafePids(pids);
      if (safePids.length === 0) return;
      if (platform === "win32") {
        const script = [
          "$raw = $env:ROAMER_CLOSE_PIDS",
          "if (-not $raw) { exit 0 }",
          "$ids = @($raw | ConvertFrom-Json)",
          "foreach ($id in $ids) { try { $p = Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowHandle -ne 0) { $null = $p.CloseMainWindow() } } catch {} }",
        ].join("; ");
        await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          {
            timeout: 3500,
            windowsHide: true,
            env: { ...process.env, ROAMER_CLOSE_PIDS: JSON.stringify(safePids) },
          },
        ).catch(() => {});
        for (const pid of safePids) {
          await execFileAsync("taskkill", ["/PID", String(pid)], {
            timeout: 2500,
            windowsHide: true,
          }).catch(() => {});
        }
        return;
      }

      for (const pid of safePids) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // ignore exited pid
        }
      }
    },

    async forceKill(pids: number[]): Promise<void> {
      const safePids = filterSafePids(pids);
      if (safePids.length === 0) return;
      if (platform === "win32") {
        for (const pid of safePids) {
          await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"], {
            timeout: 3500,
            windowsHide: true,
          }).catch(() => {});
        }
        const psKill = [
          "$raw = $env:ROAMER_KILL_PIDS",
          "if (-not $raw) { exit 0 }",
          "$ids = @($raw | ConvertFrom-Json)",
          "foreach ($id in $ids) { try { Stop-Process -Id ([int]$id) -Force -ErrorAction SilentlyContinue } catch {} }",
        ].join("; ");
        await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", psKill],
          {
            timeout: 3500,
            windowsHide: true,
            env: { ...process.env, ROAMER_KILL_PIDS: JSON.stringify(safePids) },
          },
        ).catch(() => {});
        return;
      }

      for (const pid of safePids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // ignore exited pid
        }
      }
    },

    async forceKillAppDir(appDir: string): Promise<void> {
      if (!isSafeAppInstallDir(appDir, platform)) return;
      const resolvedDir = path.resolve(appDir).replace(/[\\/]+$/, "");
      if (platform === "win32") {
        const prefix = `${resolvedDir}\\`;
        const bannedList = Array.from(BANNED_CLIENT_PROCESS_NAMES);
        const script = [
          "$prefix = $env:ROAMER_KILL_DIR",
          "$selfPid = [int]$env:ROAMER_SELF_PID",
          "$parentPid = [int]$env:ROAMER_PARENT_PID",
          "$banned = @($env:ROAMER_BANNED_NAMES | ConvertFrom-Json)",
          "if (-not $prefix) { exit 0 }",
          "$procs = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, 'OrdinalIgnoreCase') })",
          "foreach ($p in $procs) {",
          "  $id = [int]$p.ProcessId",
          "  if ($id -le 0 -or $id -eq $selfPid -or $id -eq $parentPid) { continue }",
          "  $stem = ([string]$p.Name).ToLowerInvariant() -replace '\\.exe$',''",
          "  if ($banned -contains $stem) { continue }",
          "  try { & taskkill /PID $id /T /F 2>$null | Out-Null } catch {}",
          "  try { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } catch {}",
          "}",
        ].join("; ");
        await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          {
            timeout: 5000,
            windowsHide: true,
            env: {
              ...process.env,
              ROAMER_KILL_DIR: prefix,
              ROAMER_SELF_PID: String(process.pid),
              ROAMER_PARENT_PID: String(process.ppid),
              ROAMER_BANNED_NAMES: JSON.stringify(bannedList),
            },
          },
        ).catch(() => {});
      }
    },

    async launchExecutable(executablePath: string): Promise<boolean> {
      const trimmed = executablePath.trim();
      if (!trimmed || /[\u0000-\u001f]/.test(trimmed)) return false;
      if (platform === "win32" && isWindowsAppsPath(trimmed)) {
        return false;
      }
      if (!fs.existsSync(trimmed)) return false;
      try {
        const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
        for (const key of Object.keys(cleanEnv)) {
          if (
            key === "ELECTRON_RUN_AS_NODE" ||
            key === "ELECTRON_NO_ATTACH_CONSOLE" ||
            key.startsWith("ARCHIVE_") ||
            key.startsWith("ROAMER_")
          ) {
            delete cleanEnv[key];
          }
        }
        const child = spawn(trimmed, [], {
          detached: true,
          stdio: "ignore",
          windowsHide: false,
          env: cleanEnv,
        });
        child.unref();
        return true;
      } catch {
        return false;
      }
    },

    async launchProtocol(uri: string): Promise<boolean> {
      const trimmed = uri.trim();
      const match = /^([a-z][a-z0-9+.-]{1,31}):\/\/$/i.exec(trimmed);
      if (!match || BANNED_LAUNCH_SCHEMES.has(match[1].toLowerCase())) {
        return false;
      }
      try {
        if (platform === "win32") {
          const child = spawn("explorer.exe", [trimmed], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          });
          child.unref();
          return true;
        }
        const opener = platform === "darwin" ? "open" : "xdg-open";
        const child = spawn(opener, [trimmed], {
          detached: true,
          stdio: "ignore",
        });
        child.unref();
        return true;
      } catch {
        return false;
      }
    },
  };
}
