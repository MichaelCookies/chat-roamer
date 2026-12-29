import { CliReplies } from "./cli-replies";
import { runProtocolSession } from "./cli-protocol-session";
import type { ProtocolPlan } from "../shared/cli-protocol";
import { CliOutputReader, CliResumeFailure, formatCliExitError } from "./cli-output";
export { extractConversationIdFromLine, formatCliExitError } from "./cli-output";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ContextMail, Harness } from "../shared/types";
import { ExecutionInterrupted, mailText } from "./mailbox-engine";
import type { PluginHost } from "./plugin-host";
import type { CliSpec, CliWindowsNpmNativeSpec, WindowsNativeArch } from "./plugin-manifest";
import type { CliQueryRequest, CliQueryResult, CreateCliPlan, WakeCliPlan } from "./plugin-toolbox";

export interface ResolvedCli {
  command: string;
  prefixArgs: string[];
  env?: NodeJS.ProcessEnv;
}

export interface ResolveCliOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  userHome?: string;
}

export function collectPathEnv(env: NodeJS.ProcessEnv = process.env): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(env)) {
    if (/^path$/i.test(key) && typeof val === "string" && val.trim()) {
      parts.push(val.trim());
    }
  }
  return parts.join(path.delimiter);
}

function isWithinRealDir(realBaseDir: string, targetPath: string): boolean {
  try {
    const realTarget = fs.realpathSync.native(targetPath);
    const rel = path.relative(realBaseDir, realTarget);
    return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function buildNativeCliEnv(
  baseEnv: NodeJS.ProcessEnv,
  prependPathDir: string | undefined,
  extraEnv: Record<string, string> | undefined,
): NodeJS.ProcessEnv | undefined {
  if (!prependPathDir && (!extraEnv || Object.keys(extraEnv).length === 0)) {
    return undefined;
  }
  const merged: NodeJS.ProcessEnv = { ...baseEnv };
  if (prependPathDir) {
    const existingPathKey = Object.keys(merged).find((k) => /^path$/i.test(k)) ?? "PATH";
    const existingPath = collectPathEnv(merged);
    for (const key of Object.keys(merged)) {
      if (/^path$/i.test(key) && key !== existingPathKey) {
        delete merged[key];
      }
    }
    const existingParts = existingPath.split(path.delimiter).filter(Boolean);
    const alreadyPresent = existingParts.some(
      (part) => part.toLowerCase() === prependPathDir.toLowerCase(),
    );
    merged[existingPathKey] = alreadyPresent
      ? existingPath
      : [prependPathDir, existingPath].filter(Boolean).join(path.delimiter);
  }
  if (extraEnv) {
    Object.assign(merged, extraEnv);
  }
  return merged;
}

function resolveWindowsNpmNative(
  baseDir: string,
  realBaseDir: string,
  jsEntry: string,
  nativeSpec: CliWindowsNpmNativeSpec,
  env: NodeJS.ProcessEnv,
  arch: NodeJS.Architecture,
): ResolvedCli | undefined {
  if (arch !== "x64" && arch !== "arm64") return undefined;
  const targetArch: WindowsNativeArch = arch;
  const binaryRel = nativeSpec.binaryByArch[targetArch];
  if (!binaryRel) return undefined;

  let pkgRoot = path.dirname(jsEntry);
  let cursor = pkgRoot;
  for (let depth = 0; depth < 4; depth += 1) {
    if (!isWithinRealDir(realBaseDir, cursor)) break;
    try {
      if (fs.statSync(path.join(cursor, "package.json")).isFile()) {
        pkgRoot = cursor;
        break;
      }
    } catch {
      // 继续向上找包根目录
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  const archPkg = nativeSpec.archPackages?.[targetArch];
  const archPkgParts = archPkg ? archPkg.split("/") : null;
  const searchRoots: string[] = [];
  if (archPkgParts) {
    searchRoots.push(path.join(pkgRoot, "node_modules", ...archPkgParts));
    searchRoots.push(path.join(baseDir, "node_modules", ...archPkgParts));
  }
  searchRoots.push(pkgRoot);

  const pathDirRel = nativeSpec.pathDirByArch?.[targetArch];
  for (const root of searchRoots) {
    const candidateExe = path.resolve(root, binaryRel);
    if (!isWithinRealDir(realBaseDir, candidateExe)) continue;
    try {
      if (!fs.statSync(candidateExe).isFile()) continue;
    } catch {
      continue;
    }

    let prependPathDir: string | undefined;
    if (pathDirRel) {
      const candidatePathDir = path.resolve(root, pathDirRel);
      if (isWithinRealDir(realBaseDir, candidatePathDir)) {
        try {
          if (fs.statSync(candidatePathDir).isDirectory()) {
            prependPathDir = candidatePathDir;
          }
        } catch {
          // 附加工具目录不存在时忽略
        }
      }
    }

    return {
      command: candidateExe,
      prefixArgs: [],
      env: buildNativeCliEnv(env, prependPathDir, nativeSpec.env),
    };
  }
  return undefined;
}

function resolveWindowsCmdShim(
  dir: string,
  cmdFile: string,
  spec: CliSpec,
  env: NodeJS.ProcessEnv,
  arch: NodeJS.Architecture,
): ResolvedCli | undefined {
  try {
    const stat = fs.statSync(cmdFile);
    if (!stat.isFile() || stat.size > 16_384) return undefined;
    const raw = fs.readFileSync(cmdFile, "utf8");
    const match = raw.match(/(?:%~dp0|%dp0%)[\\/]([^\r\n"]+?\.c?m?js)"/i);
    if (!match) return undefined;
    const baseDir = path.resolve(dir);
    const jsEntry = path.resolve(baseDir, match[1]);
    const rel = path.relative(baseDir, jsEntry);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
    const realBaseDir = fs.realpathSync.native(baseDir);
    const actual = path.relative(realBaseDir, fs.realpathSync.native(jsEntry));
    if (!actual || actual.startsWith("..") || path.isAbsolute(actual) || !fs.statSync(jsEntry).isFile()) return undefined;
    if (spec.windowsNpmNative) {
      const nativeResolved = resolveWindowsNpmNative(
        baseDir,
        realBaseDir,
        jsEntry,
        spec.windowsNpmNative,
        env,
        arch,
      );
      if (nativeResolved) return nativeResolved;
    }
    return {
      command: process.execPath,
      prefixArgs: [jsEntry],
      env: process.versions.electron
        ? { ...env, ELECTRON_RUN_AS_NODE: "1" }
        : undefined,
    };
  } catch {
    return undefined;
  }
}

function tryWindowsExecutable(filePath: string): ResolvedCli | undefined {
  try {
    if (fs.statSync(filePath).isFile()) {
      return { command: filePath, prefixArgs: [] };
    }
  } catch {
    // 路径不存在
  }
  return undefined;
}

function tryPosixExecutable(filePath: string): ResolvedCli | undefined {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    if (fs.statSync(filePath).isFile()) {
      return { command: filePath, prefixArgs: [] };
    }
  } catch {
    // 不可执行或不存在
  }
  return undefined;
}

const APPX_CACHE_MS = 60_000;
const packages = new Map<string, { checkedAt: number; result?: ResolvedCli }>();

function findWindowsAppFromRegistry(windowsAppsDir: string, spec: CliSpec): ResolvedCli | undefined {
  const now = Date.now();
  const appxCache = packages.get(spec.commandKey);
  if (appxCache && now - appxCache.checkedAt < APPX_CACHE_MS) {
    return appxCache.result;
  }
  let result: ResolvedCli | undefined;
  try {
    const out = execFileSync(
      "reg.exe",
      [
        "query",
        "HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages",
        "/k",
        "/f",
        spec.appxPrefix!,
      ],
      { encoding: "utf8", windowsHide: true, timeout: 2000 },
    );
    const pkgNames: string[] = [];
    for (const line of out.split(/\r?\n/)) {
      const name = line.split("\\").at(-1)?.trim();
      if (name?.startsWith(spec.appxPrefix!) && /^[a-z0-9._-]+$/i.test(name)) pkgNames.push(name);
    }
    pkgNames.sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" }));
    for (const pkgName of pkgNames) {
      const candidate = path.join(windowsAppsDir, pkgName, "app", "resources", `${spec.commandKey}.exe`);
      const found = tryWindowsExecutable(candidate);
      if (found) {
        result = found;
        break;
      }
    }
  } catch {
    // 无注册表项或查询超时时静默回落
  }
  packages.set(spec.commandKey, { checkedAt: now, result });
  return result;
}

function findWindowsAppExecutable(
  spec: CliSpec,
  env: NodeJS.ProcessEnv,
  allowRegistryLookup = true,
): ResolvedCli | undefined {
  const programFiles = env.ProgramFiles || env.PROGRAMFILES || "C:\\Program Files";
  const windowsAppsDir = path.join(programFiles, "WindowsApps");
  try {
    const dirs = fs
      .readdirSync(windowsAppsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(spec.appxPrefix!))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" }));
    for (const dirName of dirs) {
      const candidate = path.join(windowsAppsDir, dirName, "app", "resources", `${spec.commandKey}.exe`);
      const found = tryWindowsExecutable(candidate);
      if (found) return found;
    }
  } catch {
    // Windows 11 默认限制普通用户列出 WindowsApps，改为读取当前用户 HKCU 包名映射直达子目录
    if (allowRegistryLookup) {
      return findWindowsAppFromRegistry(windowsAppsDir, spec);
    }
  }
  return undefined;
}

function findFallbackCli(
  spec: CliSpec,
  opts: Required<Pick<ResolveCliOptions, "env" | "platform" | "arch" | "userHome">> & {
    allowRegistryLookup: boolean;
  },
): ResolvedCli | undefined {
  const { env, platform, arch, userHome, allowRegistryLookup } = opts;
  const baseName = spec.commandKey;

  if (platform === "win32") {
    const appData = env.APPDATA || env.AppData || path.join(userHome, "AppData", "Roaming");
    const localAppData =
      env.LOCALAPPDATA || env.LocalAppData || path.join(userHome, "AppData", "Local");

    const bundled = spec.appxPrefix && findWindowsAppExecutable(spec, env, allowRegistryLookup);
    const local = spec.localBin && tryWindowsExecutable(path.join(localAppData, spec.localBin, `${baseName}.exe`));
    const user = tryWindowsExecutable(path.join(userHome, ".local", "bin", `${baseName}.exe`));
    const shim = resolveWindowsCmdShim(
      path.join(appData, "npm"),
      path.join(appData, "npm", `${baseName}.cmd`),
      spec,
      env,
      arch,
    );
    return spec.appxPrefix ? bundled || shim || user || local || undefined : local || user || shim;
  }

  for (const dir of [
    path.join(userHome, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]) {
    const found = tryPosixExecutable(path.join(dir, baseName));
    if (found) return found;
  }
  return undefined;
}

export function resolveCliCommand(
  source: Harness,
  pathOrOpts: string | ResolveCliOptions | undefined,
  host: PluginHost,
): ResolvedCli | undefined {
  const spec = host.manifest(source)?.cli;
  if (!spec || !host.hasPermission(source, "spawn_cli")) return undefined;
  const opts: ResolveCliOptions =
    typeof pathOrOpts === "string" ? {} : (pathOrOpts ?? {});
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const userHome = opts.userHome ?? os.homedir();
  const pathEnv =
    typeof pathOrOpts === "string" ? pathOrOpts : collectPathEnv(env);
  const baseName = spec.commandKey;
  const isWin = platform === "win32";

  for (const entry of pathEnv.split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g, "").trim();
    if (!dir || !path.isAbsolute(dir)) continue;
    if (isWin) {
      const exe = tryWindowsExecutable(path.join(dir, `${baseName}.exe`));
      if (exe) return exe;
      const shim = resolveWindowsCmdShim(dir, path.join(dir, `${baseName}.cmd`), spec, env, arch);
      if (shim) return shim;
      continue;
    }
    const found = tryPosixExecutable(path.join(dir, baseName));
    if (found) return found;
  }

  if (typeof pathOrOpts === "string") {
    return undefined;
  }

  return findFallbackCli(spec, {
    env,
    platform,
    arch,
    userHome,
    allowRegistryLookup: !opts.env,
  });
}

export function availableCli(host: PluginHost): Record<string, boolean> {
  return Object.fromEntries(host.collaborators().map(({id}) => [id, Boolean(resolveCliCommand(id, undefined, host))]));
}

export async function buildCliLaunchArgs(
  source: Harness,
  conversationId: string,
  text: string,
  host: PluginHost,
  modelConfig?: { targetModel?: string; targetEffort?: string; targetServiceTier?: string; wantReply?: boolean },
) {
  const plan = await host.invoke<WakeCliPlan>(source, "buildWakePlan", {
    targetConversationId: conversationId,
    text,
    ...(modelConfig?.wantReply ? { wantReply: true } : {}),
    ...(modelConfig?.targetModel ? { targetModel: modelConfig.targetModel } : {}),
    ...(modelConfig?.targetEffort ? { targetEffort: modelConfig.targetEffort } : {}),
    ...(modelConfig?.targetServiceTier ? { targetServiceTier: modelConfig.targetServiceTier } : {}),
  });
  if (!plan || plan.commandKey !== host.manifest(source)?.cli?.commandKey || !host.hasPermission(source, "spawn_cli") ||
      !Array.isArray(plan.args) || plan.args.some(v => typeof v !== "string" || v.includes("\0")) ||
      (plan.errors !== undefined && (!Array.isArray(plan.errors) || plan.errors.some(rule =>
        typeof rule?.contains !== "string" || typeof rule.message !== "string"))) ||
      (plan.stdinText !== undefined && typeof plan.stdinText !== "string")) throw new Error("无效的唤醒计划");
  return plan;
}

export async function buildCliCreatePlan(
  source: Harness,
  input: {
    text: string;
    cwd?: string;
    targetModel?: string;
    targetEffort?: string;
    targetServiceTier?: string;
  },
  host: PluginHost,
): Promise<CreateCliPlan> {
  const plan = await host.invoke<CreateCliPlan>(source, "buildCreatePlan", input);
  if (!plan || plan.commandKey !== host.manifest(source)?.cli?.commandKey || !host.hasPermission(source, "spawn_cli") ||
      !Array.isArray(plan.args) || plan.args.some(v => typeof v !== "string" || v.includes("\0")) ||
      (plan.preallocatedConversationId !== undefined &&
        !/^[a-z0-9][a-z0-9_.-]{0,199}$/i.test(plan.preallocatedConversationId)) ||
      (plan.errors !== undefined && (!Array.isArray(plan.errors) || plan.errors.some(rule =>
        typeof rule?.contains !== "string" || typeof rule.message !== "string"))) ||
      (plan.stdinText !== undefined && typeof plan.stdinText !== "string")) {
    throw new Error("无效的新建会话计划");
  }
  return plan;
}

function killChildProcessTree(child: ReturnType<typeof spawn>) {
  const pid = child.pid;
  if (!pid || child.exitCode !== null || child.signalCode !== null) return;
  const killChild = () => {
    try { child.kill("SIGKILL"); } catch { /* 可能已退出 */ }
  };
  if (process.platform === "win32") {
    const taskkill = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    execFile(taskkill, ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 750 },
      (error) => { if (error) killChild(); });
  } else {
    try { process.kill(-pid, "SIGKILL"); } catch { killChild(); }
  }
}

export async function executeCliQuery(
  req: CliQueryRequest,
  host: PluginHost,
  scope?: { source: Harness; cwd?: string; extraEnv?: Record<string, string> },
): Promise<CliQueryResult> {
  const plugin = host.collaborators().find(
    (entry) => (!scope || entry.id === scope.source) && entry.cli?.commandKey === req.commandKey && host.hasPermission(entry.id, "spawn_cli"),
  );
  if (!plugin) return { ok: false, stdout: "", stderr: "", error: "未授权或未知命令" };
  const resolved = resolveCliCommand(plugin.id, undefined, host);
  if (!resolved) return { ok: false, stdout: "", stderr: "", error: `未检测到 ${plugin.cli?.commandKey} CLI` };
  const args = Array.isArray(req.args) ? req.args : [];
  if (args.some((v) => typeof v !== "string" || v.includes("\0"))) {
    return { ok: false, stdout: "", stderr: "", error: "命令参数无效" };
  }
  const messages = Array.isArray(req.stdinMessages)
    ? req.stdinMessages.filter((v): v is string => typeof v === "string")
    : [];
  const timeoutMs = Math.max(500, Math.min(Number(req.timeoutMs) || 8000, 15_000));
  const maxStdout = 512 * 1024;
  const maxStderr = 16 * 1024;

  return await new Promise<CliQueryResult>((resolve) => {
    const child = spawn(resolved.command, [...resolved.prefixArgs, ...args], {
      shell: false,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: [messages.length > 0 ? "pipe" : "ignore", "pipe", "pipe"],
      ...(scope?.cwd ? { cwd: scope.cwd } : {}),
      env: scope?.extraEnv ? { ...(resolved.env ?? process.env), ...scope.extraEnv } : resolved.env,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let lineBuffer = "";
    let stepIndex = 0;
    let settled = false;
    let firstMsgId: number | string | undefined;

    if (messages.length > 0) {
      try {
        const parsedFirst = JSON.parse(messages[0]) as { id?: number | string };
        firstMsgId = parsedFirst?.id;
      } catch {
        // non-JSON stdin line
      }
    }

    const done = (result: CliQueryResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.stdin?.end(); } catch { /* ignore */ }
      killChildProcessTree(child);
      resolve(result);
    };

    const timer = setTimeout(() => {
      done({
        ok: false,
        exitCode: child.exitCode,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        error: "CLI 查询超时",
      });
    }, timeoutMs);
    timer.unref();

    const maybeAdvanceHandshake = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      try {
        const obj = JSON.parse(trimmed) as { id?: number | string };
        if (messages.length > 1 && stepIndex === 0) {
          if (firstMsgId === undefined || obj.id === firstMsgId) {
            stepIndex = 1;
            for (const msg of messages.slice(1)) {
              child.stdin?.write(`${msg}\n`, "utf8");
            }
            if (req.stopOnJsonId === undefined) child.stdin?.end();
          }
        }
        if (req.stopOnJsonId !== undefined && obj.id === req.stopOnJsonId) {
          done({
            ok: true,
            exitCode: 0,
            stdout: Buffer.concat(stdoutChunks).toString("utf8"),
            stderr: Buffer.concat(stderrChunks).toString("utf8"),
          });
        }
      } catch {
        // ignore partial or non-json line
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes < maxStdout) {
        const slice = chunk.subarray(0, maxStdout - stdoutBytes);
        stdoutBytes += slice.length;
        stdoutChunks.push(slice);
      }
      if (messages.length > 0 || req.stopOnJsonId !== undefined) {
        lineBuffer += chunk.toString("utf8");
        const parts = lineBuffer.split(/\r?\n/);
        lineBuffer = parts.pop() ?? "";
        for (const line of parts) maybeAdvanceHandshake(line);
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= maxStderr) return;
      const slice = chunk.subarray(0, maxStderr - stderrBytes);
      stderrBytes += slice.length;
      stderrChunks.push(slice);
    });

    if (messages.length > 0 && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.write(`${messages[0]}\n`, "utf8");
      if (messages.length === 1 && req.stopOnJsonId === undefined) child.stdin.end();
    }

    child.once("error", (err) => {
      done({ ok: false, stdout: Buffer.concat(stdoutChunks).toString("utf8"), stderr: Buffer.concat(stderrChunks).toString("utf8"), error: err.message });
    });
    child.once("close", (code) => {
      if (lineBuffer && (messages.length > 0 || req.stopOnJsonId !== undefined)) {
        maybeAdvanceHandshake(lineBuffer);
      }
      if (settled) return;
      done({
        ok: code === 0,
        exitCode: code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

export const DEFAULT_CLI_IDLE_TIMEOUT_MS = 30 * 60_000;
export const DEFAULT_CLI_HARD_TIMEOUT_MS = 180 * 60_000;
export const DEFAULT_CLI_ACTIVITY_POLL_MS = 15_000;

export class TaskCancelledByUserError extends Error {
  readonly isUserCancelled = true as const;
  constructor(message = "已由用户手动停止运行") {
    super(message);
    this.name = "TaskCancelledByUserError";
  }
}

export interface CliRunOptions {
  collectOutput?: (chunk: Buffer) => void;
  protocolChannel?: string;
  cwd?: string;
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
  userAbortSignal?: AbortSignal;
  /** 无新输出且目标会话无新进展时的空闲超时（默认 15 分钟） */
  idleTimeoutMs?: number;
  /** 单次后台运行的绝对总时长上限（默认 90 分钟） */
  hardTimeoutMs?: number;
  /** 检查外部会话活动的时间间隔（默认 15 秒） */
  activityPollMs?: number;
  /** 外部会话活跃时间戳探测（用于静默等待工具/写盘时续命空闲计时器） */
  probeActivityTimestamp?: () => Promise<number | null>;
  host: PluginHost;
  onConversationId?: (id: string) => void;
}

/** 每个网关独立管理本服务启动的 CLI，避免停止一个服务时影响另一个实例。 */
export class CliSupervisor {
  readonly replies = new CliReplies();
  private readonly controller = new AbortController();
  private readonly active = new Set<Promise<void>>();
  private readonly taskControllers = new Map<string, AbortController>();

  constructor(private readonly runner: typeof runCli = runCli) {}

  get activeCount(): number {
    return this.active.size;
  }

  isRunning(mailId: string): boolean {
    return this.taskControllers.has(mailId);
  }

  abort(mailId: string): boolean {
    const ctrl = this.taskControllers.get(mailId);
    if (!ctrl) return false;
    ctrl.abort();
    return true;
  }

  async run(item: ContextMail, options: CliRunOptions) {
    if (this.controller.signal.aborted) throw new Error("服务正在退出，任务已保留");
    const taskCtrl = new AbortController();
    this.taskControllers.set(item.id, taskCtrl);
    const task = this.replies.capture(item, options.host, collectOutput => this.runner(item, {
      ...options, collectOutput, signal: this.controller.signal, userAbortSignal: taskCtrl.signal,
    }));
    this.active.add(task);
    try { await task; }
    finally {
      this.active.delete(task);
      if (this.taskControllers.get(item.id) === taskCtrl) {
        this.taskControllers.delete(item.id);
      }
    }
  }

  async shutdown() {
    this.controller.abort();
    await Promise.allSettled([...this.active]);
    this.replies.clear();
  }
}

export async function runCli(item: ContextMail, options: CliRunOptions) {
  if (options.signal?.aborted) throw new Error("服务正在退出，任务已保留");
  const id = item.targetConversationId;
  if (!id || !/^[a-z0-9][a-z0-9_.-]{0,199}$/i.test(id)) throw new Error("CLI 续跑需要有效会话 ID");
  const { host } = options;
  const resolved = resolveCliCommand(item.targetSource, undefined, host);
  if (!resolved) throw new Error(`未检测到 ${item.targetSource} CLI`);
  const text = mailText(item);
  const { args, stdinText, errors, parseReply, nativeQueueOnRejection } = await buildCliLaunchArgs(item.targetSource, id, text, host, {
    wantReply: !!options.collectOutput,
    targetModel: item.targetModel,
    targetEffort: item.targetEffort,
    targetServiceTier: item.targetServiceTier,
  });
  if (options.signal?.aborted) throw new Error("服务正在退出，任务已保留");
  let cwd: string | undefined;
  const candidateCwd = options?.cwd || item.targetCwd;
  if (candidateCwd) {
    try {
      if (fs.statSync(candidateCwd).isDirectory()) cwd = candidateCwd;
    } catch {
      // 目录不存在时保持默认工作目录
    }
  }
  const mergedEnv =
    options.extraEnv && Object.keys(options.extraEnv).length > 0
      ? { ...(resolved.env ?? process.env), ...options.extraEnv }
      : resolved.env;
  await executeCliProcess({
    mode: "resume",
    nativeQueueOnRejection, parseReply,
    command: resolved.command,
    args: [...resolved.prefixArgs, ...args],
    env: mergedEnv,
    cwd,
    stdinText,
    errors: errors ?? host.manifest(item.targetSource)?.cli?.errors,
    options,
  });
}

export async function runCliCreate(item: ContextMail, options: CliRunOptions) {
  if (options.signal?.aborted) throw new Error("服务正在退出，任务已保留");
  const { host } = options;
  const resolved = resolveCliCommand(item.targetSource, undefined, host);
  if (!resolved) throw new Error(`未检测到 ${item.targetSource} CLI`);
  const candidateCwd = options?.cwd || item.targetCwd;
  let cwd: string | undefined;
  if (candidateCwd) {
    try {
      if (fs.statSync(candidateCwd).isDirectory()) cwd = candidateCwd;
    } catch {
      throw new Error("目标工作区目录不存在");
    }
    if (!cwd) throw new Error("目标工作区路径不是目录");
  }
  const input = {
    text: mailText(item), cwd, targetModel: item.targetModel,
    targetEffort: item.targetEffort, targetServiceTier: item.targetServiceTier,
  };
  const mergedEnv = options.extraEnv ? { ...(resolved.env ?? process.env), ...options.extraEnv } : resolved.env;
  if (options.protocolChannel) {
    const source = item.targetSource;
    const channel = host.capabilities(source).channels?.find(ch => ch.id === options.protocolChannel);
    if (!cwd || !channel?.supportsCreate || channel.createTransport !== "stdio-rpc") throw new Error("未授权的协议通道");
    const plan = await host.invoke<ProtocolPlan>(source, "buildNativeCreatePlan", { ...input, channelId: channel.id });
    return runProtocolSession(plan, {
      ...options, source, ...resolved, cwd, env: mergedEnv,
      idleTimeoutMs: options.idleTimeoutMs ?? DEFAULT_CLI_IDLE_TIMEOUT_MS,
      hardTimeoutMs: options.hardTimeoutMs ?? DEFAULT_CLI_HARD_TIMEOUT_MS,
      cancelled: () => new TaskCancelledByUserError(), killTree: killChildProcessTree,
    });
  }
  const plan = await buildCliCreatePlan(item.targetSource, input, host);
  if (options.signal?.aborted) throw new Error("服务正在退出，任务已保留");
  await executeCliProcess({
    mode: "create",
    parseReply: plan.parseReply,
    preallocatedConversationId: plan.preallocatedConversationId,
    command: resolved.command,
    args: [...resolved.prefixArgs, ...plan.args],
    env: mergedEnv,
    cwd,
    stdinText: plan.stdinText,
    errors: plan.errors ?? host.manifest(item.targetSource)?.cli?.errors,
    outputParse: plan.preallocatedConversationId ? undefined : plan.outputParse,
    options,
  });
}

async function executeCliProcess(params: {
  mode: "create" | "resume";
  nativeQueueOnRejection?: boolean;
  parseReply?: boolean;
  preallocatedConversationId?: string;
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  stdinText?: string;
  errors?: Array<{ contains: string; message: string }>;
  outputParse?: CreateCliPlan["outputParse"];
  options: CliRunOptions;
}) {
  const { command, args, env, cwd, stdinText, errors, outputParse, options } = params;
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: [
        stdinText !== undefined ? "pipe" : "ignore",
        "pipe",
        "pipe",
      ],
      ...(cwd ? { cwd } : {}),
      ...(env ? { env } : {}),
    });
    const rawIdle = options.idleTimeoutMs ?? DEFAULT_CLI_IDLE_TIMEOUT_MS;
    const idleTimeoutMs = rawIdle <= 0 ? 0 : Math.max(100, rawIdle);
    const rawHard = options.hardTimeoutMs ?? DEFAULT_CLI_HARD_TIMEOUT_MS;
    const hardTimeoutMs =
      rawHard <= 0 ? 0 : Math.max(idleTimeoutMs > 0 ? idleTimeoutMs : 100, rawHard);
    const activityPollMs = Math.max(
      50,
      Math.min(
        options.activityPollMs ?? DEFAULT_CLI_ACTIVITY_POLL_MS,
        idleTimeoutMs > 0 ? Math.max(50, Math.floor(idleTimeoutMs / 3)) : DEFAULT_CLI_ACTIVITY_POLL_MS,
      ),
    );

    let hasOutput = false;
    let stderrBytes = 0;
    const stderrChunks: Buffer[] = [];
    const preallocated = params.preallocatedConversationId;
    if (preallocated) child.once("spawn", () => options.onConversationId?.(preallocated));
    const output = outputParse && new CliOutputReader(outputParse, options.onConversationId);
    let userCancelled: TaskCancelledByUserError | undefined;
    let interrupted: ExecutionInterrupted | undefined;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let hardTimer: ReturnType<typeof setTimeout> | undefined;
    let activityTimer: ReturnType<typeof setInterval> | undefined;
    let lastExternalActivityTs: number | null = null;
    let probingActivity = false;
    let finished = false;

    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(idleTimer);
      clearTimeout(hardTimer);
      clearInterval(activityTimer);
      clearTimeout(forceTimer);
      options.signal?.removeEventListener("abort", onAbort);
      options.userAbortSignal?.removeEventListener("abort", onUserAbort);
      if (userCancelled || interrupted || error) reject(userCancelled ?? interrupted ?? error);
      else resolve();
    };
    const terminateTree = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return finish();
      const killChild = () => {
        if (finished) return;
        try { child.kill("SIGKILL"); } catch { /* 可能已退出 */ }
      };
      forceTimer = setTimeout(() => {
        killChild();
        child.stdin?.destroy();
        child.stderr?.destroy();
        child.stdout?.destroy();
        child.unref();
        finish();
      }, 800);
      killChildProcessTree(child);
    };
    const interrupt = (reason: string, timeoutKind?: "idle" | "hard_cap") => {
      if (finished || interrupted || userCancelled) return;
      const target = params.mode === "create" ? "工作区中的新对话" : "原对话";
      interrupted = new ExecutionInterrupted(
        `${reason}，请先打开${target}确认结果再决定是否重新发送`,
        timeoutKind,
      );
      terminateTree();
    };
    const abortByUser = () => {
      if (finished || userCancelled) return;
      userCancelled = new TaskCancelledByUserError();
      terminateTree();
    };

    const resetIdleTimer = () => {
      if (finished || interrupted || idleTimeoutMs <= 0) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        const mins = Math.round(idleTimeoutMs / 60_000);
        const label =
          mins >= 1
            ? `超过 ${mins} 分钟没有新进展，已自动暂停`
            : "长时间没有新进展，已自动暂停";
        interrupt(label, "idle");
      }, idleTimeoutMs);
      idleTimer.unref();
    };

    resetIdleTimer();
    if (hardTimeoutMs > 0) {
      hardTimer = setTimeout(() => {
        const mins = Math.round(hardTimeoutMs / 60_000);
        const label =
          mins >= 1
            ? `连续运行已达 ${mins} 分钟上限，已自动暂停`
            : "连续运行已达时长上限，已自动暂停";
        interrupt(label, "hard_cap");
      }, hardTimeoutMs);
      hardTimer.unref();
    }

    if (options.probeActivityTimestamp && idleTimeoutMs > 0) {
      const probe = options.probeActivityTimestamp;
      void probe()
        .then((ts) => {
          if (typeof ts === "number" && Number.isFinite(ts)) {
            lastExternalActivityTs = ts;
          }
        })
        .catch(() => undefined);
      activityTimer = setInterval(() => {
        if (finished || interrupted || probingActivity) return;
        probingActivity = true;
        void probe()
          .then((ts) => {
            if (typeof ts === "number" && Number.isFinite(ts)) {
              if (lastExternalActivityTs === null) {
                lastExternalActivityTs = ts;
              } else if (ts > lastExternalActivityTs) {
                lastExternalActivityTs = ts;
                resetIdleTimer();
              }
            }
          })
          .catch(() => undefined)
          .finally(() => {
            probingActivity = false;
          });
      }, activityPollMs);
      activityTimer.unref();
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.length > 0) resetIdleTimer();
      if (chunk.length > 0) hasOutput = true;
      if (output) output.write(chunk);
      if (params.parseReply === true) options.collectOutput?.(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (chunk.length > 0) resetIdleTimer();
      if (stderrBytes >= 4096) return;
      const slice = chunk.subarray(0, 4096 - stderrBytes);
      stderrBytes += slice.length;
      stderrChunks.push(slice);
    });
    if (stdinText !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(stdinText, "utf8");
    }
    const onAbort = () => interrupt("服务关闭，后台运行中断");
    const onUserAbort = () => abortByUser();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.userAbortSignal?.aborted) {
      abortByUser();
      return;
    }
    options.userAbortSignal?.addEventListener("abort", onUserAbort, { once: true });
    child.once("error", () => finish(new Error("无法启动 CLI，请检查安装与权限")));
    child.once("close", (code, signal) => {
      const result = output?.end();
      if (signal) return finish(new ExecutionInterrupted(params.mode === "create"
        ? "新建进程意外退出，请核对工作区中的新会话" : "后台进程意外退出，请核对原会话"));
      if (code !== 0 || result?.error) {
        const detail = result?.error || Buffer.concat(stderrChunks).toString("utf8");
        const message = formatCliExitError(code, detail, errors, params.mode);
        if (params.mode === "resume" && params.nativeQueueOnRejection === true && !hasOutput && code && stderrBytes < 4096) {
          return finish(new CliResumeFailure(message, code, detail));
        }
        return finish(new Error(message));
      }
      if (output && !result?.id) return finish(new Error("新建任务结束但未收到会话 ID，请先核对工作区中的新会话"));
      finish();
    });
  });
}
