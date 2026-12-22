import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ClientConnectionStatus,
  ClientFileLockDetails,
  ClientProcessInfo,
  Harness,
  HookPreview,
  McpStdioLaunchSpec,
} from "../shared/types";
import { builtinHost, type PluginHost } from "../core/plugin-host";
import {
  ConfigFileLockError,
  configRoot,
  configRevision,
  isFsLockError,
  planConfig,
  commitPlans,
  type ConfigPlan,
} from "../core/config-patcher";
import type { ConfigPatchIntent } from "../core/plugin-toolbox";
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
}

export function resolveMcpStdioEntry(launch: BridgeLaunch): string {
  return path.resolve(launch.stdioEntry || path.join(path.dirname(launch.entry), "mcp.mjs"));
}

export function resolveMcpStdioLaunch(launch: BridgeLaunch, client?: Harness): McpStdioLaunchSpec {
  const stdioEntry = resolveMcpStdioEntry(launch);
  const command = launch.stdioCommand || launch.executable;
  const baseArgs = launch.stdioArgs && launch.stdioArgs.length > 0
    ? [...launch.stdioArgs]
    : launch.electron
      ? [stdioEntry]
      : ["--no-warnings", stdioEntry];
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

function bridgeCommand(launch: BridgeLaunch, client: Harness, event: string, protocol: string) {
  const args = [launch.executable, launch.entry, `--data-dir=${launch.dataDir}`, `--${marker}`, `--harness=${client}`, `--event=${event}`, `--protocol=${protocol}`];
  const single = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  if (process.platform !== "win32") return (launch.electron ? "ELECTRON_RUN_AS_NODE=1 " : "") + args.map(single).join(" ");
  const wrapper = windowsHookWrapperPath(launch.dataDir);
  assertSafeBridgeArgs([...args, wrapper]);
  return `cmd.exe /d /c "${wrapper}" --${marker} --harness=${client} --event=${event} --protocol=${protocol}`;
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
  const protocol = manifest?.sourceCapabilities?.hookProtocol;
  if (!host.hasPermission(id, "edit_client_config") || !manifest?.configFiles || !protocol) throw new Error("未授权的客户端配置");
  return { paths: manifest.configFiles, protocol };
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
): Promise<Plan[]> {
  const { paths, protocol } = requireConfig(host, client);
  const allowed = new Set<string>();
  const commands: Record<string, string> = {};
  if (launch) {
    allowed.add(paths[scope]);
    if (scope === "global" && paths.featureFile) allowed.add(paths.featureFile);
    const prompt = protocol === "antigravity_hooks" ? "pre_invocation" : "user_prompt_submit";
    for (const event of ["stop", prompt]) commands[event] = bridgeCommand(launch, client, event, protocol);
  }
  const hasMcp = Boolean(stdio || endpoint);
  if (hasMcp) allowed.add(paths.mcp);
  const plans = [...allowed].map(rel => planConfig(root, rel, scope));
  const patches = await host.invoke<ConfigPatchIntent[]>(client, hasMcp ? "planClientConnect" : "planHooks", {
    action, scope, commands, endpoint, stdio, files: plans.map(p => ({ relPath: p.relative, before: p.before })),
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

export interface InspectClientRuntimeContext {
  expectedEndpoint?: string;
  expectedLaunch?: BridgeLaunch;
  activeClientIds?: ReadonlySet<string>;
  staleSessionClientIds?: ReadonlySet<string>;
  runningProcessesByClient?: ReadonlyMap<string, ClientProcessInfo[]>;
  autoSyncedClients?: ReadonlySet<string>;
  startupLockErrors?: ReadonlyMap<string, ClientFileLockDetails>;
}

function normalizePathKey(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isScriptArg(arg: string): boolean {
  return /[\\/]mcp\.(?:m?js|ts)$/i.test(arg);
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
  await Promise.all(host.collaborators().map(async ({ id }) => {
    clients[id] = {
      harness: id,
      connected: false,
      mcpConnected: false,
      hookConnected: false,
      healthState: "unconfigured",
      hasLiveSession: false,
    };
    try {
      const { paths } = requireConfig(host, id);
      const files = Object.fromEntries([paths.global, paths.mcp].map(rel => {
        try { return [rel, planConfig(root, rel, "global").before]; } catch { return [rel, ""]; }
      }));
      const status = await host.invoke<ClientConnectionStatus>(id, "inspectClient", files);
      const manifest = host.manifest(id);
      const canRestartClient =
        Boolean(manifest) &&
        host.hasPermission(id, "edit_client_config") &&
        resolvePluginProcessNames(manifest).length > 0;
      const runningProcesses = runtimeContext?.runningProcessesByClient?.get(id) ?? [];
      const runningProcessNames = Array.from(new Set(runningProcesses.map((p) => p.name)));
      const autoSyncedOnStartup = Boolean(runtimeContext?.autoSyncedClients?.has(id));
      const lockError = runtimeContext?.startupLockErrors?.get(id);
      const mcpConnected = status.mcpConnected === true, hookConnected = status.hookConnected === true;
      const connected = mcpConnected && hookConnected;
      const hasLiveSession = Boolean(runtimeContext?.activeClientIds?.has(id));
      const sessionStale = Boolean(runtimeContext?.staleSessionClientIds?.has(id));
      let driftReason: string | undefined;
      let reloadReason: string | undefined;
      let healthState: ClientConnectionStatus["healthState"];

      if (!mcpConnected && !hookConnected) {
        healthState = "unconfigured";
      } else if (mcpConnected !== hookConnected) {
        healthState = "drifted";
        driftReason = mcpConnected ? "Hook 监听未写入配置" : "MCP 端点未写入配置";
      } else {
        if (lockError) {
          driftReason = lockError.message;
        } else if (runtimeContext?.expectedLaunch) {
          const expectedStdio = resolveMcpStdioLaunch(runtimeContext.expectedLaunch, id);
          if (status.configuredTransport !== "stdio" || !status.configuredStdio) {
            driftReason = "当前仍为旧版 HTTP 直连配置，需升级为可自动重连的本地桥接";
          } else if (!stdioLaunchMatches(status.configuredStdio, expectedStdio)) {
            driftReason = "MCP 桥接脚本路径或数据目录与当前运行实例不一致";
          } else if (
            status.configuredHookCommand &&
            !hookCommandMatches(status.configuredHookCommand, runtimeContext.expectedLaunch)
          ) {
            driftReason = "Hook 桥接脚本路径失效或指向旧版本";
          }
        } else if (
          runtimeContext?.expectedEndpoint &&
          status.configuredEndpoint &&
          !endpointsMatch(status.configuredEndpoint, runtimeContext.expectedEndpoint)
        ) {
          driftReason = "MCP 配置端口或地址与当前运行实例不一致";
        }
        if (driftReason) {
          healthState = "drifted";
        } else if (hasLiveSession && sessionStale) {
          healthState = "needs_reload";
          reloadReason = "MCP 工具或权限已变更，对应软件尚未刷新工具列表，重启客户端即可生效";
        } else if (hasLiveSession) {
          healthState = "active";
        } else if (runningProcesses.length > 0) {
          healthState = "needs_reload";
          reloadReason = autoSyncedOnStartup
            ? "配置与桥接脚本已随新版自动对齐，重启对应软件即可建立新版 MCP 会话"
            : "检测到对应软件正在运行但未连接当前 MCP 会话，重启客户端即可生效";
        } else {
          healthState = "waiting_handshake";
        }
      }

      clients[id] = {
        harness: id,
        connected,
        mcpConnected,
        hookConnected,
        healthState,
        driftReason,
        reloadReason,
        configuredEndpoint: status.configuredEndpoint,
        configuredTransport: status.configuredTransport,
        configuredStdio: status.configuredStdio,
        configuredHookCommand: status.configuredHookCommand,
        hasLiveSession,
        autoSyncedOnStartup: autoSyncedOnStartup || undefined,
        runningProcessCount: runningProcesses.length,
        runningProcessNames: runningProcessNames.length > 0 ? runningProcessNames : undefined,
        canRestartClient,
        lockError,
      };
    } catch { /* 单个客户端未授权或配置损坏时保留未连接状态 */ }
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
) {
  const root = configRoot("global", undefined, home);
  const stdio = resolveMcpStdioLaunch(launch, client);
  const plans = await planEdits(host, client, root, "global", action, launch, endpoint, stdio);
  checkBridge(launch, action, true);
  if (action === "install") writeWindowsHookWrapper(launch);
  const backups = Array.from(commitPlans(plans).values());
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
    if (!info.mcpConnected && !info.hookConnected) continue;
    if (info.healthState !== "drifted") continue;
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

export async function syncConnectedMcpEndpoint(endpoint: string, home = os.homedir(), host = builtinHost) {
  if (!fs.existsSync(home)) return [];
  const root = configRoot("global", undefined, home);
  const status = await inspectClientConnections(root, host);
  // 仅同步仍使用 HTTP 直连 URL 的客户端；已升级为 stdio-bridge 的客户端自动通过 runtime.json 发现端口，避免降级回写 URL。
  const updated = Object.keys(status).filter(
    (id) => status[id].mcpConnected && status[id].configuredTransport === "http",
  );
  if (updated.length === 0) return [];
  const plans = await Promise.all(updated.map(id => planEdits(host, id, root, "global", "install", undefined, endpoint)));
  for (const id of updated) requireConfig(host, id);
  commitPlans(plans.flat());
  return updated;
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
  const backups = commitPlans(plans);
  for (const [i, plan] of plans.entries()) view.files[i].backup = backups.get(plan.relative);
  return view;
}
