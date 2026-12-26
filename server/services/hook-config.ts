import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ClientConnectionStatus,
  ClientDiagnosticSnapshot,
  ClientFileLockDetails,
  ClientProcessInfo,
  Harness,
  HookPreview,
  McpStdioLaunchSpec,
  ProcessProbeSnapshot,
} from "../../shared/types";
import { cleanupClientBridgeProcesses } from "./bridge-process-cleaner";
import { resolveClientConnectionStatus } from "./client-connection-state";
import type { EvaluatedClientSession } from "./mcp-session-tracker";
import { builtinHost, type PluginHost } from "../../core/plugin-host";
import {
  ConfigFileLockError,
  configRoot,
  configRevision,
  isFsLockError,
  planConfig,
  commitPlans,
  type ConfigPlan,
} from "../../core/config-patcher";
import type { ConfigPatchIntent } from "../../core/plugin-toolbox";
import {
  probeClientProcesses,
  resolvePluginProcessNames,
  type ClientProcessDriver,
} from "./client-process";

const marker = "chat-roamer-mailbox";
type Action = "install" | "uninstall";
export interface BridgeLaunch {
  executable: string;
  entry: string;
  dataDir: string;
  electron: boolean;
  stdioEntry?: string;
  stdioCommand?: string;
  stdioArgs?: string[];
  stdioEnv?: Record<string, string>;
  /**
   * 显式覆盖外部独立 Node.js 可执行路径：
   * - `undefined`：自动探测位于安装目录（$INSTDIR）之外的 Node >= 18
   * - `string`：直接使用指定路径（用于测试或自定义运行时）
   * - `null`：禁用独立 Node 探测，强制回退到应用内置运行时
   */
  standaloneNodeExecutable?: string | null;
}

const standaloneNodeCache = new Map<string, boolean>();

function isPathInsideDir(targetPath: string, dirPath: string): boolean {
  const normTarget = normalizePathKey(targetPath);
  const normDir = normalizePathKey(dirPath).replace(/[\\/]+$/, "");
  const sep = process.platform === "win32" ? "\\" : "/";
  return normTarget === normDir || normTarget.startsWith(`${normDir}${sep}`);
}

function isSupportedNodeExecutable(candidate: string): boolean {
  const key = normalizePathKey(candidate);
  const cached = standaloneNodeCache.get(key);
  if (cached !== undefined) return cached;
  let ok = false;
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const out = execFileSync(candidate, ["-p", "process.versions.node"], {
        timeout: 1500,
        windowsHide: true,
        encoding: "utf8",
      }).trim();
      const major = Number.parseInt(out.split(".")[0] || "", 10);
      ok = Number.isFinite(major) && major >= 18;
    }
  } catch {
    ok = false;
  }
  standaloneNodeCache.set(key, ok);
  return ok;
}

function expandWindowsEnvVars(raw: string, fallbackEnv: NodeJS.ProcessEnv): string {
  return raw.replace(/%([^%]+)%/g, (full, name: string) => {
    const direct = fallbackEnv[name];
    if (typeof direct === "string" && direct) return direct;
    const matchedKey = Object.keys(fallbackEnv).find((k) => k.toLowerCase() === name.toLowerCase());
    return matchedKey && fallbackEnv[matchedKey] ? String(fallbackEnv[matchedKey]) : full;
  });
}

function readWindowsUserRegistryPathDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  if (process.platform !== "win32") return [];
  const systemRoot = env.SystemRoot || env.windir || "C:\\Windows";
  const regExe = path.join(systemRoot, "System32", "reg.exe");
  try {
    const out = execFileSync(regExe, ["query", "HKCU\\Environment", "/v", "Path"], {
      timeout: 800,
      windowsHide: true,
      encoding: "utf8",
    });
    const match = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.+)$/im.exec(out);
    if (!match?.[1]) return [];
    return expandWindowsEnvVars(match[1].trim(), env)
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 探测位于应用安装目录（$INSTDIR）之外的独立 Node.js >= 18 运行时。
 * 将长驻的 MCP stdio-bridge 运行在独立 Node 上可彻底与 NSIS 安装目录解耦，避免自动更新时被安装包强制终结。
 */
export function resolveStandaloneNodeExecutable(
  installDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const blockedDir = installDir?.trim() ? path.resolve(installDir) : undefined;
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (candidate?: string) => {
    if (!candidate || !candidate.trim()) return;
    const resolved = path.resolve(candidate.trim());
    const key = normalizePathKey(resolved);
    if (seen.has(key)) return;
    seen.add(key);
    if (blockedDir && isPathInsideDir(resolved, blockedDir)) return;
    candidates.push(resolved);
  };

  if (!process.versions.electron && env === process.env) {
    add(process.execPath);
  }

  const binName = process.platform === "win32" ? "node.exe" : "node";
  const pathParts: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (/^path$/i.test(k) && typeof v === "string" && v.trim()) {
      pathParts.push(...v.split(path.delimiter));
    }
  }
  for (const dir of pathParts) {
    if (dir.trim()) add(path.join(dir.trim(), binName));
  }

  if (process.platform === "win32") {
    const home = env.USERPROFILE || os.homedir();
    const programFiles = env.ProgramFiles || "C:\\Program Files";
    const programW6432 = env.ProgramW6432 || "";
    const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const appData = env.APPDATA || path.join(home, "AppData", "Roaming");
    const nvmSymlink = env.NVM_SYMLINK || "";
    const nvmHome = env.NVM_HOME || "";
    const fnmMultishell = env.FNM_MULTISHELL_PATH || "";

    if (fnmMultishell) add(path.join(fnmMultishell, "node.exe"));
    if (nvmSymlink) add(path.join(nvmSymlink, "node.exe"));
    add(path.join(localAppData, "Author Software", "nvm", ".nodejs", "node.exe"));
    add(path.join(appData, "Author Software", "nvm", ".nodejs", "node.exe"));
    if (nvmHome) add(path.join(nvmHome, ".nodejs", "node.exe"));
    add(path.join(programFiles, "nodejs", "node.exe"));
    if (programW6432) add(path.join(programW6432, "nodejs", "node.exe"));
    add(path.join(localAppData, "Programs", "nodejs", "node.exe"));
    add(path.join(home, ".volta", "bin", "node.exe"));
    add(path.join(home, "scoop", "shims", "node.exe"));

    if (env === process.env) {
      for (const regDir of readWindowsUserRegistryPathDirs(env)) {
        add(path.join(regDir, binName));
      }
    }
  } else {
    add("/opt/homebrew/bin/node");
    add("/usr/local/bin/node");
    add("/usr/bin/node");
  }

  for (const candidate of candidates) {
    if (isSupportedNodeExecutable(candidate)) return candidate;
  }
  return undefined;
}

export function resolveMcpStdioEntry(launch: BridgeLaunch): string {
  return path.resolve(launch.stdioEntry || path.join(path.dirname(launch.entry), "mcp.mjs"));
}

export function stagedMcpBridgePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), "mcp-bridge.mjs");
}

/**
 * 将主程序内置的 mcp.mjs 原子同步到数据目录（<dataDir>/mcp-bridge.mjs），
 * 使外部助手配置彻底脱离应用安装目录（$INSTDIR），在自动更新期间保持脚本路径稳定且不锁安装包文件。
 */
export function writeStagedMcpBridge(launch: BridgeLaunch): string {
  const source = resolveMcpStdioEntry(launch);
  const target = stagedMcpBridgePath(launch.dataDir);
  if (normalizePathKey(source) === normalizePathKey(target)) return target;
  const content = fs.readFileSync(source, "utf8");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === content) {
      return target;
    }
  } catch {
    // 读取失败时尝试覆盖写入
  }
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, "utf8");
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    const lockCode = isFsLockError(err);
    if (lockCode) {
      throw new ConfigFileLockError(
        target,
        lockCode,
        "无法更新 MCP 桥接脚本 mcp-bridge.mjs：文件正被占用，请稍后重试",
      );
    }
    throw err;
  }
  return target;
}

export function resolveMcpStdioLaunch(launch: BridgeLaunch, client?: Harness): McpStdioLaunchSpec {
  const stagedScript = stagedMcpBridgePath(launch.dataDir);
  const installDir = launch.electron ? path.dirname(path.resolve(launch.executable)) : undefined;
  const standaloneNode =
    launch.standaloneNodeExecutable === null
      ? undefined
      : typeof launch.standaloneNodeExecutable === "string" && launch.standaloneNodeExecutable.trim()
        ? path.resolve(launch.standaloneNodeExecutable.trim())
        : resolveStandaloneNodeExecutable(installDir);

  if (standaloneNode) {
    const args = ["--no-warnings", stagedScript, ...(client ? [`--client=${client}`] : [])];
    return {
      command: standaloneNode,
      args,
      env: {
        ARCHIVE_DATA_DIR: path.resolve(launch.dataDir),
      },
    };
  }

  // 无独立 Node.js 时回退到应用内置 Electron/Node 运行时，仍指向数据目录内的 mcp-bridge.mjs
  const command = launch.stdioCommand || launch.executable;
  const baseArgs = launch.electron ? [stagedScript] : ["--no-warnings", stagedScript];
  const args = client ? [...baseArgs, `--client=${client}`] : baseArgs;
  const env: Record<string, string> = {
    ...(launch.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    ARCHIVE_DATA_DIR: path.resolve(launch.dataDir),
    ...(launch.stdioEnv ?? {}),
  };
  return { command, args, env };
}

const WINDOWS_UNSAFE_ARG_RE = /[\r\n"%$`!&|^<>]/;

export function windowsHookWrapperPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), "hook-bridge.cmd");
}

function assertSafeBridgeArgs(args: string[]) {
  if (args.some((s) => WINDOWS_UNSAFE_ARG_RE.test(s))) {
    throw new Error("运行路径包含命令行特殊字符，请更换安装目录");
  }
}

export function buildWindowsHookWrapperContent(launch: BridgeLaunch): string {
  const wrapper = windowsHookWrapperPath(launch.dataDir);
  const exe = path.win32.resolve(launch.executable);
  const entry = path.win32.resolve(launch.entry);
  const dataDir = path.win32.resolve(launch.dataDir);
  assertSafeBridgeArgs([exe, entry, dataDir, wrapper]);
  const lines = ["@echo off", "chcp 65001 >nul"];
  if (launch.electron) lines.push('set "ELECTRON_RUN_AS_NODE=1"');
  lines.push(`"${exe}" "${entry}" "--data-dir=${dataDir}" %*`, "");
  return lines.join("\r\n");
}

export function writeWindowsHookWrapper(launch: BridgeLaunch): string {
  if (process.platform !== "win32") return "";
  const wrapper = windowsHookWrapperPath(launch.dataDir);
  const expectedContent = buildWindowsHookWrapperContent(launch);
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  try {
    if (fs.existsSync(wrapper)) {
      const existing = fs.readFileSync(wrapper, "utf8");
      if (existing.replace(/\r\n/g, "\n") === expectedContent.replace(/\r\n/g, "\n")) {
        return wrapper;
      }
    }
  } catch {
    // 读取失败时尝试重写
  }
  const tmp = `${wrapper}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, expectedContent, "utf8");
    fs.renameSync(tmp, wrapper);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    const lockCode = isFsLockError(err);
    if (lockCode) {
      throw new ConfigFileLockError(
        wrapper,
        lockCode,
        "无法更新桥接启动脚本 hook-bridge.cmd：文件正被目标软件占用，请关闭对应软件后重试",
      );
    }
    throw err;
  }
  return wrapper;
}

function bridgeCommand(launch: BridgeLaunch, client: Harness, event: string, envelope: string) {
  const args = [launch.executable, launch.entry, `--data-dir=${launch.dataDir}`, `--${marker}`, `--harness=${client}`, `--event=${event}`, `--envelope=${envelope}`];
  const single = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  if (process.platform !== "win32") return (launch.electron ? "ELECTRON_RUN_AS_NODE=1 " : "") + args.map(single).join(" ");
  const wrapper = windowsHookWrapperPath(launch.dataDir);
  assertSafeBridgeArgs([...args, wrapper]);
  return `cmd.exe /d /c "${wrapper}" --${marker} --harness=${client} --event=${event} --envelope=${envelope}`;
}

function checkBridge(launch: BridgeLaunch, action: Action, requireStdio = false) {
  if (action !== "install") return;
  if (!fs.existsSync(launch.entry)) throw new Error("缺少桥接脚本，请先执行 npm run build:server");
  if (requireStdio && !fs.existsSync(resolveMcpStdioEntry(launch))) {
    throw new Error("缺少 MCP 桥接脚本 mcp.mjs，请先执行 npm run build:server");
  }
}

type Scope = "global" | "workspace";
type Plan = ConfigPlan & Pick<ConfigPatchIntent, "snippet" | "diff">;
function requireConfig(host: PluginHost, id: string) {
  const manifest = host.manifest(id);
  const hookBridge = manifest?.sourceCapabilities?.hookBridge;
  if (!host.hasPermission(id, "edit_client_config") || !manifest?.configFiles || !hookBridge) throw new Error("未授权的客户端配置");
  return { paths: manifest.configFiles, hookBridge };
}

async function planEdits(
  host: PluginHost,
  client: Harness,
  root: string,
  scope: Scope,
  action: Action,
  launch?: BridgeLaunch,
  endpoint?: string,
  stdio?: McpStdioLaunchSpec,
  connectOptions?: { reloadNonce?: string; clearDisabled?: boolean },
): Promise<Plan[]> {
  const { paths, hookBridge } = requireConfig(host, client);
  const allowed = new Set<string>();
  const commands: Record<string, string> = {};
  if (launch) {
    allowed.add(paths[scope]);
    if (scope === "global" && paths.featureFile) allowed.add(paths.featureFile);
    for (const event of ["stop", hookBridge.promptEvent]) {
      commands[event] = bridgeCommand(launch, client, event, hookBridge.responseEnvelope);
    }
  }
  const hasMcp = Boolean(stdio || endpoint);
  if (hasMcp) allowed.add(paths.mcp);
  const plans = [...allowed].map(rel => planConfig(root, rel, scope));
  const patches = await host.invoke<ConfigPatchIntent[]>(client, hasMcp ? "planClientConnect" : "planHooks", {
    action,
    scope,
    commands,
    endpoint,
    stdio,
    reloadNonce: connectOptions?.reloadNonce,
    clearDisabled: connectOptions?.clearDisabled,
    files: plans.map(p => ({ relPath: p.relative, before: p.before })),
  });
  requireConfig(host, client);
  if (!Array.isArray(patches) || patches.length !== plans.length) throw new Error("配置计划不完整");
  return plans.map((plan, i) => {
    const patch = patches[i];
    if (patch?.relPath !== plan.relative || typeof patch.afterText !== "string" ||
        typeof patch.diff !== "string" || typeof patch.snippet !== "string") throw new Error("配置计划与授权范围不符");
    return { ...plan, after: patch.afterText, diff: patch.diff, snippet: patch.snippet };
  });
}

export interface ClientFailureRecord {
  reason: string;
  updatedAt: string;
}

function clientFailuresFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), "client-failures.json");
}

export function readClientFailures(dataDir?: string): Record<string, ClientFailureRecord> {
  if (!dataDir) return {};
  const filePath = clientFailuresFilePath(dataDir);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ClientFailureRecord> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (val && typeof val === "object" && typeof (val as Record<string, unknown>).reason === "string") {
        out[key] = {
          reason: String((val as Record<string, unknown>).reason),
          updatedAt:
            typeof (val as Record<string, unknown>).updatedAt === "string"
              ? String((val as Record<string, unknown>).updatedAt)
              : new Date().toISOString(),
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeClientFailures(dataDir: string, records: Record<string, ClientFailureRecord>): void {
  const filePath = clientFailuresFilePath(dataDir);
  if (Object.keys(records).length === 0) {
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // ignore
    }
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

export function recordClientFailure(dataDir: string, client: Harness, reason: string): void {
  const current = readClientFailures(dataDir);
  current[client] = { reason, updatedAt: new Date().toISOString() };
  writeClientFailures(dataDir, current);
}

export function clearClientFailure(dataDir: string, client: Harness): void {
  const current = readClientFailures(dataDir);
  if (!(client in current)) return;
  delete current[client];
  writeClientFailures(dataDir, current);
}

export interface InspectClientRuntimeContext {
  mcpEnabled?: boolean;
  serverInstanceId?: string;
  expectedEndpoint?: string;
  expectedLaunch?: BridgeLaunch;
  activeClientIds?: ReadonlySet<string>;
  loadedToolsByClient?: ReadonlyMap<string, number>;
  staleSessionClientIds?: ReadonlySet<string>;
  evaluateSession?: (
    clientId: string,
    options: { requiresToolsList: boolean; toolsSyncTimeoutMs: number },
  ) => EvaluatedClientSession | undefined;
  processSnapshotsByClient?: ReadonlyMap<string, ProcessProbeSnapshot>;
  runningProcessesByClient?: ReadonlyMap<string, ClientProcessInfo[]>;
  autoSyncedClients?: ReadonlySet<string>;
  startupLockErrors?: ReadonlyMap<string, ClientFileLockDetails>;
  clientFailures?: Readonly<Record<string, ClientFailureRecord>>;
  restartingUntilByClient?: ReadonlyMap<string, number>;
}

function normalizePathKey(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isScriptArg(arg: string): boolean {
  return /[\\/]mcp(?:-bridge)?\.(?:m?js|ts)$/i.test(arg);
}

function stdioLaunchMatches(configured: McpStdioLaunchSpec, expected: McpStdioLaunchSpec): boolean {
  if (normalizePathKey(configured.command) !== normalizePathKey(expected.command)) return false;
  if (configured.args.length !== expected.args.length) return false;
  for (let i = 0; i < expected.args.length; i++) {
    const actualArg = configured.args[i];
    const expectedArg = expected.args[i];
    if (isScriptArg(expectedArg)) {
      if (normalizePathKey(actualArg) !== normalizePathKey(expectedArg)) return false;
      if (!fs.existsSync(actualArg)) return false;
    } else if (actualArg !== expectedArg) {
      return false;
    }
  }
  const actualEnv = configured.env ?? {};
  const expectedEnv = expected.env ?? {};
  const expectedDataDir = expectedEnv.ARCHIVE_DATA_DIR;
  if (expectedDataDir) {
    if (!actualEnv.ARCHIVE_DATA_DIR) return false;
    if (normalizePathKey(actualEnv.ARCHIVE_DATA_DIR) !== normalizePathKey(expectedDataDir)) return false;
  }
  const actualElectron = actualEnv.ELECTRON_RUN_AS_NODE === "1";
  const expectedElectron = expectedEnv.ELECTRON_RUN_AS_NODE === "1";
  if (actualElectron !== expectedElectron) return false;
  return true;
}

function endpointsMatch(configured: string, expected: string): boolean {
  if (configured === "stdio") return true;
  try {
    const a = new URL(configured);
    const b = new URL(expected);
    const loopbackHosts = new Set(["127.0.0.1", "localhost", "::1"]);
    const hostOk =
      a.hostname === b.hostname ||
      (loopbackHosts.has(a.hostname) && loopbackHosts.has(b.hostname));
    return hostOk && a.port === b.port && a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "");
  } catch {
    return configured.trim() === expected.trim();
  }
}

function extractBridgeScriptPath(command: string): string | undefined {
  const quoted = command.match(/"([^"]*?hook-bridge\.(?:mjs|cmd))"/i);
  if (quoted?.[1]) return quoted[1];
  const bare = command.match(/(\S*hook-bridge\.(?:mjs|cmd))/i);
  return bare?.[1];
}

function hookCommandMatches(configuredCommand: string, launch: BridgeLaunch): boolean {
  const scriptPath = extractBridgeScriptPath(configuredCommand);
  if (!scriptPath || !fs.existsSync(scriptPath)) return false;
  const normalized = normalizePathKey(scriptPath);
  if (scriptPath.toLowerCase().endsWith(".mjs")) {
    return normalized === normalizePathKey(launch.entry);
  }
  const expectedWrapper = windowsHookWrapperPath(launch.dataDir);
  if (normalized !== normalizePathKey(expectedWrapper)) return false;
  if (process.platform === "win32") {
    try {
      const actual = fs.readFileSync(expectedWrapper, "utf8").replace(/\r\n/g, "\n");
      const expected = buildWindowsHookWrapperContent(launch).replace(/\r\n/g, "\n");
      return actual === expected;
    } catch {
      return false;
    }
  }
  return true;
}

export async function inspectClientConnections(
  home = os.homedir(),
  host = builtinHost,
  runtimeContext?: InspectClientRuntimeContext,
): Promise<Record<Harness, ClientConnectionStatus>> {
  const root = fs.existsSync(home) ? fs.realpathSync.native(home) : home;
  const clients: Record<string, ClientConnectionStatus> = {};
  const serverInstanceId = runtimeContext?.serverInstanceId ?? "static-inspect";
  await Promise.all(host.collaborators().map(async ({ id }) => {
    clients[id] = resolveClientConnectionStatus({
      harness: id,
      displayName: id,
      mcpEnabled: runtimeContext?.mcpEnabled ?? true,
      serverInstanceId,
      mcpConfigured: false,
      hookConfigured: false,
      bridgeRuntime: "none",
      canRestartClient: false,
      autoSyncedOnStartup: false,
      inConnectingGrace: false,
    });
    try {
      const { paths } = requireConfig(host, id);
      const files = Object.fromEntries([paths.global, paths.mcp].map(rel => {
        try { return [rel, planConfig(root, rel, "global").before]; } catch { return [rel, ""]; }
      }));
      const status = await host.invoke<{
        harness: string;
        hookConfigured?: boolean;
        mcpConfigured?: boolean;
        clientDisabled?: boolean;
        hookParseError?: string;
        configParseError?: string;
        configuredEndpoint?: string;
        configuredTransport?: "stdio" | "http";
        configuredStdio?: McpStdioLaunchSpec;
        configuredHookCommand?: string;
      }>(id, "inspectClient", files);
      const manifest = host.manifest(id);
      const displayName = manifest?.clientProcess?.displayName || manifest?.name || id;
      const reloadPolicy = manifest?.clientProcess?.reloadPolicy;
      const canRestartClient =
        Boolean(manifest) &&
        host.hasPermission(id, "edit_client_config") &&
        resolvePluginProcessNames(manifest).length > 0;

      let processProbe = runtimeContext?.processSnapshotsByClient?.get(id);
      if (!processProbe && runtimeContext?.runningProcessesByClient?.has(id)) {
        const list = runtimeContext.runningProcessesByClient.get(id) ?? [];
        processProbe = {
          state: list.length > 0 ? "running" : "stopped",
          processes: list,
          observedAt: Date.now(),
          durationMs: 0,
        };
      }

      const autoSyncedOnStartup = Boolean(runtimeContext?.autoSyncedClients?.has(id));
      const lockError = runtimeContext?.startupLockErrors?.get(id);
      const failureRecord =
        runtimeContext?.clientFailures?.[id] ??
        (runtimeContext?.expectedLaunch ? readClientFailures(runtimeContext.expectedLaunch.dataDir)[id] : undefined);
      const mcpConfigured = status.mcpConfigured === true;
      const hookConfigured = status.hookConfigured === true;
      const requiresToolsList = reloadPolicy?.readySignal === "tools_list";
      const toolsSyncTimeoutMs =
        typeof reloadPolicy?.startupGraceMs === "number" && reloadPolicy.startupGraceMs >= 1000
          ? reloadPolicy.startupGraceMs
          : 20_000;

      let evaluatedSession = runtimeContext?.evaluateSession?.(id, {
        requiresToolsList,
        toolsSyncTimeoutMs,
      });
      if (!evaluatedSession && runtimeContext?.activeClientIds?.has(id)) {
        const count = runtimeContext?.loadedToolsByClient?.get(id);
        const stale = Boolean(runtimeContext?.staleSessionClientIds?.has(id));
        const verdict = stale
          ? "tools_stale"
          : requiresToolsList && count === undefined
            ? "syncing_tools"
            : count === 0
              ? "no_tools"
              : "ready";
        evaluatedSession = {
          evidence: {
            sessionId: `legacy-${id}`,
            serverInstanceId,
            clientId: id,
            clientName: id,
            transport: status.configuredTransport === "stdio" ? "stdio-bridge" : "streamable-http",
            initializedAt: Date.now(),
            lastSeenAt: Date.now(),
            streamConnected: true,
            ...(count !== undefined ? { toolsListedAt: Date.now(), listedToolCount: count } : {}),
          },
          verdict,
        };
      }

      let driftMessage: string | undefined;
      if (mcpConfigured || hookConfigured) {
        if (mcpConfigured !== hookConfigured) {
          driftMessage = mcpConfigured ? "Hook 监听未写入配置" : "MCP 端点未写入配置";
        } else if (!lockError && runtimeContext?.expectedLaunch) {
          const expectedStdio = resolveMcpStdioLaunch(runtimeContext.expectedLaunch, id);
          if (status.configuredTransport !== "stdio" || !status.configuredStdio) {
            driftMessage = "当前仍为旧版 HTTP 直连配置，需升级为可自动重连的本地桥接";
          } else if (!stdioLaunchMatches(status.configuredStdio, expectedStdio)) {
            driftMessage = "MCP 桥接脚本路径或数据目录与当前运行实例不一致";
          } else if (
            status.configuredHookCommand &&
            !hookCommandMatches(status.configuredHookCommand, runtimeContext.expectedLaunch)
          ) {
            driftMessage = "Hook 桥接脚本路径失效或指向旧版本";
          }
        } else if (
          !lockError &&
          runtimeContext?.expectedEndpoint &&
          status.configuredEndpoint &&
          !endpointsMatch(status.configuredEndpoint, runtimeContext.expectedEndpoint)
        ) {
          driftMessage = "MCP 配置端口或地址与当前运行实例不一致";
        }
      }

      let bridgeRuntime: ClientDiagnosticSnapshot["bridgeRuntime"] = "none";
      if (status.configuredTransport === "http") {
        bridgeRuntime = "http";
      } else if (status.configuredTransport === "stdio") {
        bridgeRuntime =
          status.configuredStdio?.env?.ELECTRON_RUN_AS_NODE === "1"
            ? "electron_node"
            : "standalone_node";
      }

      const restartingUntil = runtimeContext?.restartingUntilByClient?.get(id) ?? 0;
      const inConnectingGrace = restartingUntil > Date.now();

      clients[id] = resolveClientConnectionStatus({
        harness: id,
        displayName,
        mcpEnabled: runtimeContext?.mcpEnabled ?? true,
        serverInstanceId,
        mcpConfigured,
        hookConfigured,
        clientDisabled: Boolean(status.clientDisabled),
        configParseError: status.configParseError,
        hookParseError: status.hookParseError,
        driftMessage,
        lockError,
        lastFailureMessage: failureRecord?.reason,
        configuredEndpoint: status.configuredEndpoint,
        configuredTransport: status.configuredTransport,
        configuredStdio: status.configuredStdio,
        configuredHookCommand: status.configuredHookCommand,
        bridgeRuntime,
        evaluatedSession,
        processProbe,
        canRestartClient,
        reloadPolicy,
        autoSyncedOnStartup,
        inConnectingGrace,
      });
    } catch { /* 单个客户端未授权或读取异常时保留未连接初始态 */ }
  }));
  return clients;
}

export async function connectClientGlobal(
  client: Harness,
  launch: BridgeLaunch,
  endpoint: string,
  action: Action,
  home = os.homedir(),
  host = builtinHost,
  activeClientIds?: ReadonlySet<string>,
  runtimeContext?: Omit<InspectClientRuntimeContext, "expectedEndpoint" | "expectedLaunch" | "activeClientIds">,
  connectOptions?: { reloadNonce?: string; clearDisabled?: boolean },
) {
  const root = configRoot("global", undefined, home);
  const stdio = resolveMcpStdioLaunch(launch, client);
  const plans = await planEdits(
    host,
    client,
    root,
    "global",
    action,
    launch,
    endpoint,
    stdio,
    connectOptions,
  );
  checkBridge(launch, action, true);
  await cleanupClientBridgeProcesses(launch.dataDir, client);
  if (action === "install") {
    writeStagedMcpBridge(launch);
    writeWindowsHookWrapper(launch);
    clearClientFailure(launch.dataDir, client);
  }
  const backupDir = path.join(path.resolve(launch.dataDir), "backups", client);
  const backups = Array.from(commitPlans(plans, { backupDir }).values());
  return {
    clients: await inspectClientConnections(root, host, {
      ...runtimeContext,
      expectedEndpoint: endpoint,
      expectedLaunch: launch,
      activeClientIds,
    }),
    backups,
  };
}

/**
 * 用户放弃强制重启并选择断开清理时：
 * 清除目标客户端配置文件中本应用的全部 MCP 与 Hook 条目（若已无任何其他已连接客户端，一并清理数据目录的 mcp-bridge.mjs），
 * 并清除残留失败标记，使该客户端干净回到未连接（unconfigured）状态，避免顶栏常驻警告灯。
 */
export async function declineClientRestartAndCleanup(
  client: Harness,
  launch: BridgeLaunch,
  endpoint: string,
  home = os.homedir(),
  host = builtinHost,
  activeClientIds?: ReadonlySet<string>,
  runtimeContext?: Omit<InspectClientRuntimeContext, "expectedEndpoint" | "expectedLaunch" | "activeClientIds">,
): Promise<{
  clients: Record<Harness, ClientConnectionStatus>;
  backups: string[];
}> {
  const root = configRoot("global", undefined, home);
  await cleanupClientBridgeProcesses(launch.dataDir, client);
  const stdio = resolveMcpStdioLaunch(launch, client);
  const plans = await planEdits(host, client, root, "global", "uninstall", launch, endpoint, stdio);
  const backupDir = path.join(path.resolve(launch.dataDir), "backups", client);
  const backups = Array.from(commitPlans(plans, { backupDir }).values());

  clearClientFailure(launch.dataDir, client);

  const afterClients = await inspectClientConnections(root, host, {
    ...runtimeContext,
    expectedEndpoint: endpoint,
    expectedLaunch: launch,
    activeClientIds,
  });

  const anyRemainingMcp = Object.values(afterClients).some(
    (c) => Boolean(c.configuredEndpoint || c.configState !== "unconfigured"),
  );
  if (!anyRemainingMcp) {
    try {
      fs.rmSync(stagedMcpBridgePath(launch.dataDir), { force: true });
    } catch {
      // ignore cleanup error
    }
  }

  return { clients: afterClients, backups };
}

export interface StartupAutoSyncResult {
  syncedClients: Set<string>;
  lockErrors: Map<string, ClientFileLockDetails>;
}

/**
 * 启动自动对齐：仅针对已接入且发生版本/路径/端点漂移的客户端静默刷新配置与 Windows 桥接脚本，
 * 避免 APP 升级后必须手动「断开再连接」；若配置文件被目标软件占锁则记录结构化锁信息供前端引导。
 */
export async function autoSyncConnectedClientsOnStartup(
  launch: BridgeLaunch,
  endpoint: string,
  home = os.homedir(),
  host = builtinHost,
  driver?: ClientProcessDriver,
): Promise<StartupAutoSyncResult> {
  const syncedClients = new Set<string>();
  const lockErrors = new Map<string, ClientFileLockDetails>();
  if (!fs.existsSync(home) || !fs.existsSync(launch.entry) || !fs.existsSync(resolveMcpStdioEntry(launch))) {
    return { syncedClients, lockErrors };
  }
  const root = configRoot("global", undefined, home);
  const initial = await inspectClientConnections(root, host, {
    expectedEndpoint: endpoint,
    expectedLaunch: launch,
  });
  for (const [id, info] of Object.entries(initial)) {
    if (info.configState === "unconfigured" && info.hookState === "unconfigured") continue;
    if (info.clientDisabled) continue;
    if (info.viewStatus !== "drifted") continue;
    try {
      await connectClientGlobal(id, launch, endpoint, "install", root, host);
      syncedClients.add(id);
    } catch (err) {
      if (err instanceof ConfigFileLockError) {
        const probe = driver
          ? await probeClientProcesses(host, id, driver)
          : { canRestartClient: false, displayName: id, processes: [] };
        lockErrors.set(id, {
          code: "CLIENT_FILE_LOCKED",
          harness: id,
          lockedFile: err.filePath,
          runningProcesses: probe.processes,
          canRestartClient: probe.canRestartClient,
          message: err.message,
        });
      }
    }
  }
  return { syncedClients, lockErrors };
}

export async function configureHooks(input: Record<string, unknown>, launch: BridgeLaunch,
  action: Action, commit = false, home = os.homedir(), host = builtinHost): Promise<HookPreview> {
  if (typeof input.harness !== "string") throw new Error("不支持的目标客户端");
  const mode = input.scope;
  if (mode !== "global" && mode !== "workspace") throw new Error("配置作用域无效");
  const root = configRoot(mode, input.workspace, home);
  const plans = await planEdits(host, input.harness, root, mode, action, launch);
  const revision = configRevision(action, plans);
  const view: HookPreview = { revision,
    files: plans.map(p => ({ path: path.join(root, p.relative), snippet: p.snippet, diff: p.diff })),
  };
  if (!commit) return view;
  if (input.revision !== revision) throw new Error("配置或目标已变化，请重新预览");
  checkBridge(launch, action);
  if (action === "install") writeWindowsHookWrapper(launch);
  const backupDir = path.join(path.resolve(launch.dataDir), "backups", input.harness);
  const backups = commitPlans(plans, { backupDir });
  for (const [i, plan] of plans.entries()) view.files[i].backup = backups.get(plan.relative);
  return view;
}
