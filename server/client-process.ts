import path from "node:path";
import type { PluginManifest } from "../core/plugin-manifest";
import type { PluginHost } from "../core/plugin-host";
import type {
  ClientConnectionStatus,
  ClientProcessInfo,
  ClientRestartResult,
  Harness,
  ProcessProbeSnapshot,
} from "../shared/types";
import {
  BANNED_LAUNCH_SCHEMES,
  classifyProbeError,
  createNoopClientProcessDriver,
  createSystemClientProcessDriver,
  filterSafePids,
  isSafeAppInstallDir,
  isWindowsAppsPath,
  parseWindowsCimProcessJson,
  parseWindowsTasklistCsv,
  sanitizeWhitelistNames,
} from "./client-process-driver";

export {
  classifyProbeError,
  createNoopClientProcessDriver,
  createSystemClientProcessDriver,
  isSafeAppInstallDir,
  isWindowsAppsPath,
  parseWindowsCimProcessJson,
  parseWindowsTasklistCsv,
};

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

const PROBE_CACHE_TTL_MS = 1200;
const probeStateByDriver = new WeakMap<
  ClientProcessDriver,
  {
    inFlight?: Promise<Map<string, ProcessProbeSnapshot>>;
    cached?: { at: number; map: Map<string, ProcessProbeSnapshot> };
    lastGoodByClient: Map<string, ProcessProbeSnapshot>;
  }
>();

export function clearProcessSnapshotCache(driver: ClientProcessDriver): void {
  probeStateByDriver.delete(driver);
}

export async function probeAllClientProcessSnapshots(
  host: PluginHost,
  driver: ClientProcessDriver,
  options?: { platform?: NodeJS.Platform; bypassCache?: boolean },
): Promise<Map<string, ProcessProbeSnapshot>> {
  const platform = options?.platform ?? process.platform;
  let tracker = probeStateByDriver.get(driver);
  if (!tracker) {
    tracker = { lastGoodByClient: new Map() };
    probeStateByDriver.set(driver, tracker);
  }
  const now = Date.now();
  if (!options?.bypassCache && tracker.cached && now - tracker.cached.at <= PROBE_CACHE_TTL_MS) {
    return tracker.cached.map;
  }
  if (!options?.bypassCache && tracker.inFlight) {
    return tracker.inFlight;
  }

  const run = (async () => {
    const collaborators = host.collaborators();
    const namesByClient = new Map<string, string[]>();
    const unionNames = new Set<string>();
    for (const { id } of collaborators) {
      const names = resolvePluginProcessNames(host.manifest(id), platform);
      namesByClient.set(id, names);
      for (const n of names) unionNames.add(n);
    }

    const out = new Map<string, ProcessProbeSnapshot>();
    if (unionNames.size === 0) {
      const ts = Date.now();
      for (const { id } of collaborators) {
        out.set(id, { state: "stopped", processes: [], observedAt: ts, durationMs: 0 });
      }
      return out;
    }

    let unified: ProcessProbeSnapshot;
    const started = Date.now();
    if (driver.probeSnapshot) {
      unified = await driver.probeSnapshot(Array.from(unionNames));
    } else {
      try {
        const procs = await driver.listByNames(Array.from(unionNames));
        unified = {
          state: procs.length > 0 ? "running" : "stopped",
          processes: procs,
          observedAt: Date.now(),
          durationMs: Date.now() - started,
        };
      } catch (err) {
        unified = {
          state: "unknown",
          processes: [],
          observedAt: Date.now(),
          durationMs: Date.now() - started,
          errorCode: classifyProbeError(err),
        };
      }
    }

    for (const { id } of collaborators) {
      const allowed = new Set((namesByClient.get(id) ?? []).map((n) => n.toLowerCase()));
      if (allowed.size === 0) {
        out.set(id, { state: "stopped", processes: [], observedAt: unified.observedAt, durationMs: 0 });
        continue;
      }
      if (unified.state === "unknown") {
        out.set(id, {
          state: "unknown",
          processes: [],
          observedAt: unified.observedAt,
          durationMs: unified.durationMs,
          stale: tracker!.lastGoodByClient.has(id) || undefined,
          errorCode: unified.errorCode ?? "query_failed",
        });
        continue;
      }
      const matched = unified.processes.filter((p) => allowed.has(p.name.toLowerCase()));
      const snap: ProcessProbeSnapshot = {
        state: matched.length > 0 ? "running" : "stopped",
        processes: matched,
        observedAt: unified.observedAt,
        durationMs: unified.durationMs,
      };
      tracker!.lastGoodByClient.set(id, snap);
      out.set(id, snap);
    }
    tracker!.cached = { at: Date.now(), map: out };
    return out;
  })();

  tracker.inFlight = run;
  try {
    return await run;
  } finally {
    if (tracker.inFlight === run) tracker.inFlight = undefined;
  }
}

export async function probeAllClientProcesses(
  host: PluginHost,
  driver: ClientProcessDriver,
  platform: NodeJS.Platform = process.platform,
): Promise<Map<string, ClientProcessInfo[]>> {
  const snaps = await probeAllClientProcessSnapshots(host, driver, { platform });
  const map = new Map<string, ClientProcessInfo[]>();
  for (const [id, snap] of snaps.entries()) {
    map.set(id, snap.processes);
  }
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
  probeState: ProcessProbeSnapshot["state"];
}> {
  const manifest = host.manifest(harness);
  const displayName = manifest?.clientProcess?.displayName || manifest?.name || harness;
  const names = resolvePluginProcessNames(manifest, platform);
  const canRestartClient =
    Boolean(manifest) &&
    host.hasPermission(harness, "edit_client_config") &&
    names.length > 0;
  if (!canRestartClient) {
    return { canRestartClient: false, displayName, processes: [], probeState: "stopped" };
  }
  if (driver.probeSnapshot) {
    const snap = await driver.probeSnapshot(names);
    return { canRestartClient, displayName, processes: snap.processes, probeState: snap.state };
  }
  try {
    const processes = await driver.listByNames(names);
    return {
      canRestartClient,
      displayName,
      processes,
      probeState: processes.length > 0 ? "running" : "stopped",
    };
  } catch {
    return { canRestartClient, displayName, processes: [], probeState: "unknown" };
  }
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
  /** 用户确认后跳过优雅等待，直接强杀全部目标进程树 */
  immediateForce?: boolean;
  forceAfterTimeout?: boolean;
  resyncConfig?: boolean;
  relaunch?: boolean;
  gracefulTimeoutMs?: number;
  pollIntervalMs?: number;
  platform?: NodeJS.Platform;
  resyncFn?: () => Promise<{ backups: string[] }>;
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
  const effectiveImmediateForce = immediateForce === true;
  const allowSweepInstallDir = reloadPolicy?.sweepInstallDir !== false;

  const label = manifest.clientProcess?.displayName || manifest.name || harness;
  let initialProcs: ClientProcessInfo[];
  if (driver.probeSnapshot) {
    const snap = await driver.probeSnapshot(processNames);
    if (snap.state === "unknown") {
      return {
        ok: false,
        harness,
        closedPids: [],
        forcedPids: [],
        stillRunningPids: [],
        resynced: false,
        relaunched: false,
        relaunchMethod: "none",
        message: `无法确认 ${label} 当前进程状态（探测超时或受限），为避免误操作已中止重启。`,
        clients: await inspectFn({ terminated: false, relaunched: false }),
      };
    }
    initialProcs = snap.processes;
  } else {
    initialProcs = await driver.listByNames(processNames);
  }
  const initialPids = filterSafePids(initialProcs.map((p) => p.pid));
  if (initialPids.length > 0 && !initialProcs.some((p) => p.executablePath) && driver.resolveExecutablePaths) {
    const exeByPid = await driver.resolveExecutablePaths(initialPids);
    initialProcs = initialProcs.map((p) => ({
      ...p,
      executablePath: p.executablePath || exeByPid.get(p.pid),
    }));
  }
  const launchExePath = pickBestExecutablePath(initialProcs);
  const baseUri = deriveBaseLaunchUri(manifest);

  const closedPids: number[] = [];
  const forcedPids: number[] = [];
  let remaining = initialProcs;

  const pollRemaining = async (): Promise<{ ok: boolean; procs: ClientProcessInfo[] }> => {
    if (driver.probeSnapshot) {
      const snap = await driver.probeSnapshot(processNames);
      if (snap.state === "unknown") return { ok: false, procs: remaining };
      return { ok: true, procs: snap.processes };
    }
    try {
      return { ok: true, procs: await driver.listByNames(processNames) };
    } catch {
      return { ok: false, procs: remaining };
    }
  };

  if (initialPids.length > 0) {
    if (effectiveImmediateForce) {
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
          const polled = await pollRemaining();
          remaining = polled.procs;
          if (polled.ok && remaining.length === 0) break;
        }
        const stillIds = new Set(remaining.map((p) => p.pid));
        for (const pid of toKill) {
          if (!stillIds.has(pid)) killedSet.add(pid);
        }
        if (remaining.length === 0) break;
        toKill = filterSafePids(remaining.map((p) => p.pid));
      }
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
        const polled = await pollRemaining();
        remaining = polled.procs;
        if (polled.ok && remaining.length === 0) break;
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
            message: `${label} 在等待期内仍未完全退出，可能存在未保存内容或运行中任务。请手动关闭后重试，或确认强制结束残留后台进程。`,
            clients: await inspectFn({ terminated: false, relaunched: false }),
          };
        }
        await driver.forceKill(remPids);
        const forceDeadline = Date.now() + 2500;
        while (Date.now() < forceDeadline) {
          await sleep(Math.min(pollIntervalMs, Math.max(20, forceDeadline - Date.now())));
          const polled = await pollRemaining();
          remaining = polled.procs;
          if (polled.ok && remaining.length === 0) break;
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
