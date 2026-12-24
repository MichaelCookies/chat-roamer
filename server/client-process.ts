import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  BANNED_CLIENT_PROCESS_NAMES,
  type PluginManifest,
} from "../core/plugin-manifest";
import type { PluginHost } from "../core/plugin-host";
import type {
  ClientConnectionStatus,
  ClientProcessInfo,
  ClientRestartResult,
  Harness,
} from "../shared/types";

const execFileAsync = promisify(execFile);

const BANNED_LAUNCH_SCHEMES = new Set([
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

export interface ClientProcessDriver {
  listByNames(names: string[]): Promise<ClientProcessInfo[]>;
  requestGracefulClose(pids: number[]): Promise<void>;
  forceKill(pids: number[]): Promise<void>;
  /** 强杀位于目标客户端专属安装目录树下的全部驻留子进程（如独立拉起的 language_server.exe） */
  forceKillAppDir?(appDir: string): Promise<void>;
  launchExecutable(executablePath: string): Promise<boolean>;
  launchProtocol(uri: string): Promise<boolean>;
}

function normalizeProcessStem(name: string): string {
  return name.trim().toLowerCase().replace(/\.exe$/i, "");
}

function sanitizeWhitelistNames(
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

export function resolvePluginProcessNames(
  manifest?: PluginManifest,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const spec = manifest?.clientProcess;
  if (!spec) return [];
  if (platform === "win32") return sanitizeWhitelistNames(spec.windowsNames, platform);
  if (platform === "darwin") return sanitizeWhitelistNames(spec.macosNames, platform);
  return sanitizeWhitelistNames(spec.linuxNames, platform);
}

export function deriveBaseLaunchUri(manifest?: PluginManifest): string | undefined {
  const template = manifest?.sourceCapabilities?.externalOpen?.schemeTemplate?.trim();
  if (!template) return undefined;
  const match = /^([a-z][a-z0-9+.-]{1,31}):\/\//i.exec(template);
  if (!match) return undefined;
  const scheme = match[1].toLowerCase();
  if (BANNED_LAUNCH_SCHEMES.has(scheme)) return undefined;
  return `${scheme}://`;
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
    if (parts.length < 3) return false; // 至少 C:\Parent\AppName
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

function filterSafePids(pids: number[]): number[] {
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

export function createNoopClientProcessDriver(): ClientProcessDriver {
  return {
    async listByNames() {
      return [];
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
  return {
    async listByNames(names: string[]): Promise<ClientProcessInfo[]> {
      const safeNames = sanitizeWhitelistNames(names, platform);
      if (safeNames.length === 0) return [];
      if (platform === "win32") {
        try {
          const script = [
            "$raw = $env:ROAMER_PROBE_NAMES",
            "if (-not $raw) { exit 0 }",
            "$targets = @($raw | ConvertFrom-Json | ForEach-Object { $_.ToString().ToLowerInvariant() })",
            "$procs = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -and ($targets -contains $_.Name.ToLowerInvariant()) } | Select-Object ProcessId, Name, ExecutablePath)",
            "if ($procs.Count -gt 0) { $procs | ConvertTo-Json -Compress }",
          ].join("; ");
          const { stdout } = await execFileAsync(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-Command", script],
            {
              timeout: 4500,
              windowsHide: true,
              env: {
                ...process.env,
                ROAMER_PROBE_NAMES: JSON.stringify(safeNames),
              },
            },
          );
          return parseWindowsCimProcessJson(stdout, safeNames);
        } catch {
          return [];
        }
      }

      // macOS / Linux: ps -eo pid=,comm=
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
        return result;
      } catch {
        return [];
      }
    },

    async requestGracefulClose(pids: number[]): Promise<void> {
      const safePids = filterSafePids(pids);
      if (safePids.length === 0) return;
      if (platform === "win32") {
        // 先尝试通过 GUI WM_CLOSE 优雅关闭主窗口，再对剩余进程发非强制 taskkill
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
            env: {
              ...process.env,
              ROAMER_CLOSE_PIDS: JSON.stringify(safePids),
            },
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
          // 进程已退出或无权访问
        }
      }
    },

    async forceKill(pids: number[]): Promise<void> {
      const safePids = filterSafePids(pids);
      if (safePids.length === 0) return;
      if (platform === "win32") {
        // 先整棵进程树强制终结（连带清理 language_server.exe 等后台驻留子进程），再用 Stop-Process 兜底补杀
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
            env: {
              ...process.env,
              ROAMER_KILL_PIDS: JSON.stringify(safePids),
            },
          },
        ).catch(() => {});
        return;
      }

      for (const pid of safePids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // 进程已退出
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
        // 清理可能干扰外部 Electron 客户端启动的环境变量，避免被当成 Node 脚本或污染数据目录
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

export async function probeAllClientProcesses(
  host: PluginHost,
  driver: ClientProcessDriver,
  platform: NodeJS.Platform = process.platform,
): Promise<Map<string, ClientProcessInfo[]>> {
  const map = new Map<string, ClientProcessInfo[]>();
  const collaborators = host.collaborators();
  await Promise.all(
    collaborators.map(async ({ id }) => {
      const manifest = host.manifest(id);
      const names = resolvePluginProcessNames(manifest, platform);
      if (names.length === 0) {
        map.set(id, []);
        return;
      }
      const list = await driver.listByNames(names).catch(() => []);
      map.set(id, list);
    }),
  );
  return map;
}

export async function probeClientProcesses(
  host: PluginHost,
  harness: Harness,
  driver: ClientProcessDriver,
  platform: NodeJS.Platform = process.platform,
): Promise<{
  canRestartClient: boolean;
  displayName: string;
  processes: ClientProcessInfo[];
}> {
  const manifest = host.manifest(harness);
  const displayName = manifest?.clientProcess?.displayName || manifest?.name || harness;
  const names = resolvePluginProcessNames(manifest, platform);
  const canRestartClient =
    Boolean(manifest) &&
    host.hasPermission(harness, "edit_client_config") &&
    names.length > 0;
  if (!canRestartClient) {
    return { canRestartClient: false, displayName, processes: [] };
  }
  const processes = await driver.listByNames(names).catch(() => []);
  return { canRestartClient, displayName, processes };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pickBestExecutablePath(processes: ClientProcessInfo[]): string | undefined {
  const candidates = processes
    .map((p) => p.executablePath?.trim())
    .filter((p): p is string => Boolean(p));
  const nonStore = candidates.find((p) => !isWindowsAppsPath(p));
  return nonStore || candidates[0];
}

export interface RestartClientOptions {
  host: PluginHost;
  harness: Harness;
  driver: ClientProcessDriver;
  confirmed: boolean;
  /** 用户确认后跳过优雅等待，直接强杀全部目标进程树（用于托盘驻留且拒绝热重载的客户端） */
  immediateForce?: boolean;
  forceAfterTimeout?: boolean;
  resyncConfig?: boolean;
  relaunch?: boolean;
  gracefulTimeoutMs?: number;
  pollIntervalMs?: number;
  platform?: NodeJS.Platform;
  resyncFn?: () => Promise<{ backups: string[] }>;
  /** 目标客户端旧进程全部退出后、重新拉起前触发（用于驱逐旧进程遗留的内存会话） */
  onTerminated?: () => Promise<void> | void;
  inspectFn: (context?: { terminated: boolean; relaunched: boolean }) => Promise<Record<Harness, ClientConnectionStatus>>;
}

export async function restartClientSafely(
  options: RestartClientOptions,
): Promise<ClientRestartResult> {
  const {
    host,
    harness,
    driver,
    confirmed,
    immediateForce,
    forceAfterTimeout = false,
    resyncConfig = true,
    relaunch = true,
    gracefulTimeoutMs = forceAfterTimeout ? 2500 : 5000,
    pollIntervalMs = 250,
    platform = process.platform,
    resyncFn,
    inspectFn,
  } = options;

  if (!confirmed) {
    throw new Error("退出并重启目标软件必须先获得用户明确授权确认");
  }

  const manifest = host.manifest(harness);
  if (!manifest || !host.hasPermission(harness, "edit_client_config")) {
    throw new Error("未授权的客户端配置，无法执行重启操作");
  }
  const processNames = resolvePluginProcessNames(manifest, platform);
  if (processNames.length === 0) {
    throw new Error(`插件 ${manifest.name} 未声明受控进程白名单，不支持自动退出并重启`);
  }

  const reloadPolicy = manifest.clientProcess?.reloadPolicy;
  const effectiveImmediateForce =
    immediateForce ?? (reloadPolicy?.terminateMode === "immediate_force");
  const allowSweepInstallDir = reloadPolicy?.sweepInstallDir !== false;

  const label = manifest.clientProcess?.displayName || manifest.name || harness;
  const initialProcs = await driver.listByNames(processNames);
  const initialPids = filterSafePids(initialProcs.map((p) => p.pid));
  const launchExePath = pickBestExecutablePath(initialProcs);
  const baseUri = deriveBaseLaunchUri(manifest);

  const closedPids: number[] = [];
  const forcedPids: number[] = [];
  let remaining = initialProcs;

  if (initialPids.length > 0) {
    if (effectiveImmediateForce) {
      // 按插件声明或用户授权跳过优雅等待，先杀目标进程树，并仅在插件允许 sweepInstallDir 时清扫同安装目录驻留后台进程
      const appInstallDir =
        allowSweepInstallDir &&
        launchExePath &&
        isSafeAppInstallDir(path.dirname(launchExePath), platform)
          ? path.dirname(path.resolve(launchExePath))
          : undefined;
      const killedSet = new Set<number>();
      let toKill = initialPids;
      const forceDeadline = Date.now() + 3500;
      for (let pass = 0; pass < 3 && toKill.length > 0; pass++) {
        await driver.forceKill(toKill);
        if (appInstallDir && driver.forceKillAppDir) {
          await driver.forceKillAppDir(appInstallDir);
        }
        const passUntil = Math.min(forceDeadline, Date.now() + (pass === 0 ? 1200 : 800));
        while (Date.now() < passUntil) {
          await sleep(Math.min(pollIntervalMs, Math.max(20, passUntil - Date.now())));
          remaining = await driver.listByNames(processNames);
          if (remaining.length === 0) break;
        }
        const stillIds = new Set(remaining.map((p) => p.pid));
        for (const pid of toKill) {
          if (!stillIds.has(pid)) killedSet.add(pid);
        }
        if (remaining.length === 0) break;
        toKill = filterSafePids(remaining.map((p) => p.pid));
      }
      // 进程名清零后再扫一次安装目录，确保脱离父进程的 sidecar（如 language_server.exe）彻底清理
      if (remaining.length === 0 && appInstallDir && driver.forceKillAppDir) {
        await driver.forceKillAppDir(appInstallDir);
      }
      forcedPids.push(...killedSet);
      if (remaining.length > 0) {
        return {
          ok: false,
          harness,
          closedPids,
          forcedPids,
          stillRunningPids: filterSafePids(remaining.map((p) => p.pid)),
          resynced: false,
          relaunched: false,
          relaunchMethod: "none",
          message: `未能结束 ${label} 的全部残留进程（可能受系统权限保护），请手动退出该软件后重试。`,
          clients: await inspectFn({ terminated: false, relaunched: false }),
        };
      }
    } else {
      await driver.requestGracefulClose(initialPids);
      const deadline = Date.now() + Math.max(200, gracefulTimeoutMs);
      while (Date.now() < deadline) {
        await sleep(Math.min(pollIntervalMs, Math.max(20, deadline - Date.now())));
        remaining = await driver.listByNames(processNames);
        if (remaining.length === 0) break;
      }
      const stillIds = new Set(remaining.map((p) => p.pid));
      for (const pid of initialPids) {
        if (!stillIds.has(pid)) closedPids.push(pid);
      }

      if (remaining.length > 0) {
        const remPids = filterSafePids(remaining.map((p) => p.pid));
        if (!forceAfterTimeout) {
          return {
            ok: false,
            harness,
            closedPids,
            forcedPids,
            stillRunningPids: remPids,
            resynced: false,
            relaunched: false,
            relaunchMethod: "none",
            message: `${label} 在等待期内仍未完全退出，可能存在未保存内容或运行中任务。请手动关闭后重试，或勾选「超时后允许强制结束残留后台进程」后再试。`,
            clients: await inspectFn({ terminated: false, relaunched: false }),
          };
        }
        await driver.forceKill(remPids);
        const forceDeadline = Date.now() + 2500;
        while (Date.now() < forceDeadline) {
          await sleep(Math.min(pollIntervalMs, Math.max(20, forceDeadline - Date.now())));
          remaining = await driver.listByNames(processNames);
          if (remaining.length === 0) break;
        }
        const afterForceIds = new Set(remaining.map((p) => p.pid));
        for (const pid of remPids) {
          if (!afterForceIds.has(pid)) forcedPids.push(pid);
        }
        if (remaining.length > 0) {
          return {
            ok: false,
            harness,
            closedPids,
            forcedPids,
            stillRunningPids: filterSafePids(remaining.map((p) => p.pid)),
            resynced: false,
            relaunched: false,
            relaunchMethod: "none",
            message: `未能结束 ${label} 的全部残留进程（可能受系统权限保护），请手动退出该软件后重试。`,
            clients: await inspectFn(),
          };
        }
      }
    }
  }

  await options.onTerminated?.();

  let resynced = false;
  let backups: string[] | undefined;
  if (resyncConfig && resyncFn) {
    const syncOut = await resyncFn();
    resynced = true;
    backups = syncOut.backups;
  }

  let relaunched = false;
  let relaunchMethod: ClientRestartResult["relaunchMethod"] = "none";
  if (relaunch) {
    // 刚结束目标进程时短暂等待系统释放单实例互斥锁，避免重新拉起被 Windows 吞掉
    if (closedPids.length + forcedPids.length > 0) {
      await sleep(300);
    }
    if (launchExePath && (await driver.launchExecutable(launchExePath))) {
      relaunched = true;
      relaunchMethod = "executable";
    } else if (baseUri && (await driver.launchProtocol(baseUri))) {
      relaunched = true;
      relaunchMethod = "protocol";
    }
  }

  const clients = await inspectFn({ terminated: true, relaunched });
  const actionSummary =
    closedPids.length + forcedPids.length > 0
      ? `已退出 ${label} 后台进程`
      : `未检测到 ${label} 正在运行`;
  const syncSummary = resynced ? "并完成最新配置同步" : "";
  const launchSummary = relaunched
    ? `，正在重新打开 ${label}。`
    : relaunch
      ? `，请手动重新打开 ${label} 以建立新版 MCP 会话。`
      : "。";

  return {
    ok: true,
    harness,
    closedPids,
    forcedPids,
    stillRunningPids: [],
    resynced,
    relaunched,
    relaunchMethod,
    message: `${actionSummary}${syncSummary}${launchSummary}`,
    clients,
    backups,
  };
}
