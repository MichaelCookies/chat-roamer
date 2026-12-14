import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ContextMail, Harness } from "../shared/types";
import { ExecutionInterrupted, mailText } from "./mailbox";
import type { SourcePluginRegistry } from "./providers/registry";

const binaries = { antigravity: "agy", claude: "claude", codex: "codex" };
export interface ResolvedCli {
  command: string;
  prefixArgs: string[];
  env?: NodeJS.ProcessEnv;
}

export interface ResolveCliOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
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

function resolveWindowsCmdShim(dir: string, cmdFile: string): ResolvedCli | undefined {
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
    if (!fs.statSync(jsEntry).isFile()) return undefined;
    return {
      command: process.execPath,
      prefixArgs: [jsEntry],
      env: process.versions.electron
        ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" }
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

const CODEX_APPX_CACHE_MS = 60_000;
let codexAppxCache: { checkedAt: number; result?: ResolvedCli } | null = null;

function findCodexWindowsAppFromRegistry(windowsAppsDir: string): ResolvedCli | undefined {
  const now = Date.now();
  if (codexAppxCache && now - codexAppxCache.checkedAt < CODEX_APPX_CACHE_MS) {
    return codexAppxCache.result;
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
        "OpenAI.Codex_",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 2000 },
    );
    const pkgNames: string[] = [];
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/\\(OpenAI\.Codex_[^\r\n\\]+)\s*$/i);
      if (m) pkgNames.push(m[1].trim());
    }
    pkgNames.sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" }));
    for (const pkgName of pkgNames) {
      const candidate = path.join(windowsAppsDir, pkgName, "app", "resources", "codex.exe");
      const found = tryWindowsExecutable(candidate);
      if (found) {
        result = found;
        break;
      }
    }
  } catch {
    // 无注册表项或查询超时时静默回落
  }
  codexAppxCache = { checkedAt: now, result };
  return result;
}

function findCodexWindowsAppExecutable(
  env: NodeJS.ProcessEnv,
  allowRegistryLookup = true,
): ResolvedCli | undefined {
  const programFiles = env.ProgramFiles || env.PROGRAMFILES || "C:\\Program Files";
  const windowsAppsDir = path.join(programFiles, "WindowsApps");
  try {
    const dirs = fs
      .readdirSync(windowsAppsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^OpenAI\.Codex_/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" }));
    for (const dirName of dirs) {
      const candidate = path.join(windowsAppsDir, dirName, "app", "resources", "codex.exe");
      const found = tryWindowsExecutable(candidate);
      if (found) return found;
    }
  } catch {
    // Windows 11 默认限制普通用户列出 WindowsApps，改为读取当前用户 HKCU 包名映射直达子目录
    if (allowRegistryLookup) {
      return findCodexWindowsAppFromRegistry(windowsAppsDir);
    }
  }
  return undefined;
}

function findFallbackCli(
  source: Harness,
  opts: Required<Pick<ResolveCliOptions, "env" | "platform" | "userHome">> & {
    allowRegistryLookup: boolean;
  },
): ResolvedCli | undefined {
  const { env, platform, userHome, allowRegistryLookup } = opts;
  const baseName = binaries[source];

  if (platform === "win32") {
    const appData = env.APPDATA || env.AppData || path.join(userHome, "AppData", "Roaming");
    const localAppData =
      env.LOCALAPPDATA || env.LocalAppData || path.join(userHome, "AppData", "Local");

    if (source === "codex") {
      const bundled = findCodexWindowsAppExecutable(env, allowRegistryLookup);
      if (bundled) return bundled;
      const npmShim = resolveWindowsCmdShim(path.join(appData, "npm"), path.join(appData, "npm", "codex.cmd"));
      if (npmShim) return npmShim;
      return (
        tryWindowsExecutable(path.join(userHome, ".local", "bin", "codex.exe")) ||
        tryWindowsExecutable(path.join(localAppData, "Programs", "codex", "codex.exe"))
      );
    }

    if (source === "claude") {
      return (
        tryWindowsExecutable(path.join(userHome, ".local", "bin", "claude.exe")) ||
        resolveWindowsCmdShim(path.join(appData, "npm"), path.join(appData, "npm", "claude.cmd"))
      );
    }

    if (source === "antigravity") {
      return (
        tryWindowsExecutable(path.join(localAppData, "agy", "bin", "agy.exe")) ||
        tryWindowsExecutable(path.join(userHome, ".local", "bin", "agy.exe")) ||
        resolveWindowsCmdShim(path.join(appData, "npm"), path.join(appData, "npm", "agy.cmd"))
      );
    }
    return undefined;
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
  pathOrOpts?: string | ResolveCliOptions,
): ResolvedCli | undefined {
  const opts: ResolveCliOptions =
    typeof pathOrOpts === "string" ? {} : (pathOrOpts ?? {});
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const userHome = opts.userHome ?? os.homedir();
  const pathEnv =
    typeof pathOrOpts === "string" ? pathOrOpts : collectPathEnv(env);
  const baseName = binaries[source];
  const isWin = platform === "win32";

  for (const entry of pathEnv.split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g, "").trim();
    if (!dir || !path.isAbsolute(dir)) continue;
    if (isWin) {
      const exe = tryWindowsExecutable(path.join(dir, `${baseName}.exe`));
      if (exe) return exe;
      const shim = resolveWindowsCmdShim(dir, path.join(dir, `${baseName}.cmd`));
      if (shim) return shim;
      continue;
    }
    const found = tryPosixExecutable(path.join(dir, baseName));
    if (found) return found;
  }

  if (typeof pathOrOpts === "string") {
    return undefined;
  }

  return findFallbackCli(source, {
    env,
    platform,
    userHome,
    allowRegistryLookup: !opts.env,
  });
}

export function availableCli() {
  return {
    codex: Boolean(resolveCliCommand("codex")),
    claude: Boolean(resolveCliCommand("claude")),
    antigravity: Boolean(resolveCliCommand("antigravity")),
  };
}

export function buildCliLaunchArgs(
  source: Harness,
  conversationId: string,
  text: string,
): { args: string[]; stdinText?: string } {
  if (source === "codex") {
    return {
      args: ["exec", "resume", "--skip-git-repo-check", conversationId, "-"],
      stdinText: text,
    };
  }
  return {
    args: [source === "claude" ? "--resume" : "--conversation", conversationId, "-p", text],
  };
}

export function formatCliExitError(code: number | null, rawStderr: string): string {
  if (/already has an active writer/i.test(rawStderr)) {
    return "当前会话正在 Codex 窗口中打开，无法同时从后台接管。可直接切回 Codex 窗口发任意消息自动带入，或先关闭 Codex 窗口后再点「立即运行」（消息已保留）";
  }
  if (/trajectory not found/i.test(rawStderr)) {
    return "该会话属于 Antigravity IDE 对话，无法由命令行直接接管。切回 Antigravity 窗口发任意消息（或复制收件口令）即可自动带入（消息已保留）";
  }
  const lines = rawStderr
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines[lines.length - 1] ?? "";
  const summary = last.length > 240 ? `${last.slice(0, 237)}...` : last;
  return summary
    ? `本地助手续跑失败（退出码 ${code}）：${summary}（消息已保留）`
    : `本地助手续跑失败（退出码 ${code}），消息已保留`;
}

export async function resolveMailWorkspaceCwd(
  registry: SourcePluginRegistry,
  mail: ContextMail,
): Promise<string | undefined> {
  if (mail.targetCwd) return mail.targetCwd;
  if (!mail.targetConversationId) return undefined;
  try {
    const instance = registry.getEnabledInstance(mail.targetSource);
    if (!instance) return undefined;
    const detail = await instance.getConversation(mail.targetConversationId);
    if (detail?.cwd) return detail.cwd;
    const list = await instance.listConversations();
    const summary = list.items.find((c) => c.id === mail.targetConversationId);
    return summary?.cwd;
  } catch {
    return undefined;
  }
}

export interface CliRunOptions {
  cwd?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** 每个网关独立管理本服务启动的 CLI，避免停止一个服务时影响另一个实例。 */
export class CliSupervisor {
  private readonly controller = new AbortController();
  private readonly active = new Set<Promise<void>>();

  constructor(private readonly runner: typeof runCli = runCli) {}

  async run(item: ContextMail, options: CliRunOptions = {}) {
    if (this.controller.signal.aborted) throw new Error("服务正在退出，任务已保留");
    const task = this.runner(item, { ...options, signal: this.controller.signal });
    this.active.add(task);
    try { await task; }
    finally { this.active.delete(task); }
  }

  async shutdown() {
    this.controller.abort();
    await Promise.allSettled([...this.active]);
  }
}

export async function runCli(item: ContextMail, options: CliRunOptions = {}) {
  if (options.signal?.aborted) throw new Error("服务正在退出，任务已保留");
  const id = item.targetConversationId;
  if (!id || !/^[a-z0-9][a-z0-9_.-]{0,199}$/i.test(id)) throw new Error("CLI 续跑需要有效会话 ID");
  const resolved = resolveCliCommand(item.targetSource);
  if (!resolved) throw new Error(`未检测到 ${binaries[item.targetSource]} CLI`);
  const text = mailText(item);
  const { args, stdinText } = buildCliLaunchArgs(item.targetSource, id, text);
  let cwd: string | undefined;
  const candidateCwd = options?.cwd || item.targetCwd;
  if (candidateCwd) {
    try {
      if (fs.statSync(candidateCwd).isDirectory()) cwd = candidateCwd;
    } catch {
      // 目录不存在时保持默认工作目录
    }
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(resolved.command, [...resolved.prefixArgs, ...args], {
      shell: false,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: [stdinText !== undefined ? "pipe" : "ignore", "ignore", "pipe"],
      ...(cwd ? { cwd } : {}),
      ...(resolved.env ? { env: resolved.env } : {}),
    });
    let stderrBytes = 0;
    const stderrChunks: Buffer[] = [];
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= 4096) return;
      const slice = chunk.subarray(0, 4096 - stderrBytes);
      stderrBytes += slice.length;
      stderrChunks.push(slice);
    });
    if (stdinText !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(stdinText, "utf8");
    }
    let interrupted: ExecutionInterrupted | undefined;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      options.signal?.removeEventListener("abort", onAbort);
      if (interrupted || error) reject(interrupted ?? error);
      else resolve();
    };
    const interrupt = (reason: string) => {
      if (finished || interrupted) return;
      interrupted = new ExecutionInterrupted(`${reason}，请核对原会话后再决定是否重试`);
      const pid = child.pid;
      if (!pid || child.exitCode !== null || child.signalCode !== null) return finish();
      const killChild = () => {
        if (finished) return;
        try { child.kill("SIGKILL"); } catch { /* 可能已退出 */ }
      };
      // 只终止本次 spawn 所属的进程树。即使平台拒绝终止也要停止续租并交给用户核对。
      forceTimer = setTimeout(() => {
        killChild();
        child.stdin?.destroy();
        child.stderr?.destroy();
        child.unref();
        finish();
      }, 1000);
      if (process.platform === "win32") {
        const taskkill = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
        execFile(taskkill, ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 750 },
          (error) => { if (error) killChild(); });
      } else {
        try { process.kill(-pid, "SIGKILL"); } catch { killChild(); }
      }
    };
    const onAbort = () => interrupt("服务关闭，后台运行中断");
    const timer = setTimeout(() => interrupt("后台运行超时"), options.timeoutMs ?? 30 * 60_000);
    timer.unref();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", () => finish(new Error("无法启动 CLI，请检查安装与权限")));
    child.once("close", (code, signal) => {
      if (signal) return finish(new ExecutionInterrupted("后台进程意外退出，请核对原会话"));
      finish(code === 0 ? undefined : new Error(formatCliExitError(code, Buffer.concat(stderrChunks).toString("utf8"))));
    });
  });
}
