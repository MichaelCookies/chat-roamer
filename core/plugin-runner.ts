import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import type { PluginPermission } from "./plugin-manifest";
import type { ToolboxOptions } from "./plugin-toolbox";

const hooks = new Map<string, PluginPermission | undefined>([
  ["resolveAttachment", "read_sessions"], ["listConversations", "read_sessions"], ["scanSummaries", "read_sessions"], ["readDetail", "read_sessions"], ["searchConversations", "read_sessions"],
  ["resolveDeepLink", "read_sessions"], ["parseImportFile", "read_sessions"], ["resolveDefaultDir", undefined],
  ["probeActivity", "live_status"], ["diffLiveMessages", "live_status"],
  ["parseCliReply", "spawn_cli"], ["buildNativeCreatePlan", "spawn_cli"], ["advanceProtocol", "spawn_cli"],
  ["buildWakePlan", "spawn_cli"], ["buildNativeQueuePlan", "spawn_cli"], ["parseNativeQueueReceipt", "spawn_cli"],
  ["buildCreatePlan", "spawn_cli"], ["discoverModels", "spawn_cli"], ["renameConversation", "spawn_cli"],
  ["inspectClient", "edit_client_config"], ["planClientConnect", "edit_client_config"], ["planHooks", "edit_client_config"], ["exportConversation", undefined],
]);

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** 只通过结构化消息调用，永不把跨 realm 的对象、getter 或 Promise 交给主线程。 */
export class PluginRunner {
  private worker: Worker;
  private sequence = 0;
  private pending = new Map<number, PendingCall>();
  private readonly ready: Promise<unknown>;
  private stopped?: Error;
  private readonly allowed: Set<PluginPermission>;
  private lastActiveAt = Date.now();

  constructor(code: string, private options: ToolboxOptions, timeout = 2000) {
    const { cli, config, log, ...data } = options;
    this.allowed = new Set(options.grantedPermissions.filter(p => options.manifest.permissions.includes(p)));
    const candidates = import.meta.url.endsWith(".ts") ? ["../dist/server/plugin-worker.mjs"]
      : ["./plugin-worker.mjs", "../server/plugin-worker.mjs"];
    const entry = candidates.map(rel => new URL(rel, import.meta.url)).find(url => existsSync(url));
    if (!entry) throw new Error("找不到插件运行器，请先执行 npm run build:server");
    this.worker = new Worker(entry, {
      workerData: { code, options: data, timeout, hasCli: !!cli, hasConfig: !!config },
      env: {}, execArgv: ["--no-warnings"],
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    this.ready = this.wait(0, timeout + 1500);
    this.worker.on("message", ({ id, result, json, error, rpc, method, arg, level, message }) => {
      if (this.stopped) return;
      if (rpc) { void this.privileged(rpc, method, arg); return; }
      if (level === "info" || level === "warn" || level === "error") {
        if (typeof message === "string") log?.(level, message);
        return;
      }
      const call = this.pending.get(id);
      if (!call) return;
      this.pending.delete(id);
      clearTimeout(call.timer);
      this.lastActiveAt = Date.now();
      if (error) {
        call.reject(new Error(error));
        if (!id) this.dispose(new Error(error));
      } else {
        call.resolve(typeof json === "string" ? JSON.parse(json) : result);
      }
      if (!this.pending.size) this.worker.unref();
    });
    this.worker.on("error", err => this.dispose(err));
    this.worker.on("exit", () => this.dispose(new Error("插件已退出")));
  }

  private async privileged(rpc: number, method: string, arg: string) {
    try {
      let result;
      if (typeof arg !== "string") throw new Error("无效的参数");
      if (method === "probeAvailable" && this.allowed.has("spawn_cli") && this.options.cli) {
        result = await this.options.cli.probeAvailable(arg);
      } else if (method === "queryCli" && this.allowed.has("spawn_cli") && this.options.cli?.queryCli) {
        const req = JSON.parse(arg);
        if (!req || typeof req !== "object" || req.commandKey !== this.options.manifest.cli?.commandKey ||
            !Array.isArray(req.args) || req.args.some((v: unknown) => typeof v !== "string" || v.includes("\0"))) {
          throw new Error("CLI 查询请求无效");
        }
        result = await this.options.cli.queryCli(req);
      } else if (method === "inspectUserHomeFile" && this.allowed.has("edit_client_config") && this.options.config) {
        result = await this.options.config.inspectUserHomeFile(arg);
      } else throw new Error("能力未授权");
      this.worker.postMessage({ rpc, result });
    } catch (err) { this.worker.postMessage({ rpc, error: String(err) }); }
  }

  private wait(id: number, timeout: number) {
    this.worker.ref();
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => this.dispose(new Error("插件执行超时")), timeout);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  isIdle(ttlMs: number, now = Date.now()): boolean {
    return !this.stopped && this.pending.size === 0 && now - this.lastActiveAt >= ttlMs;
  }

  async invoke<T>(hook: string, ...args: unknown[]): Promise<T> {
    await this.ready;
    if (this.stopped) throw this.stopped;
    const permission = hooks.get(hook);
    if (!hooks.has(hook) || (permission && !this.allowed.has(permission))) throw new Error(`插件钩子未授权：${hook}`);
    this.lastActiveAt = Date.now();
    const id = ++this.sequence;
    this.worker.postMessage({ id, hook, args });
    return await this.wait(id, 120_000) as T;
  }

  dispose(reason = new Error("插件已卸载")) {
    if (this.stopped) return;
    this.stopped = reason;
    for (const task of this.pending.values()) {
      clearTimeout(task.timer);
      task.reject(reason);
    }
    this.pending.clear();
    // 正常停止时主动释放索引与定时器。同步死循环无法响应消息时由外层终止。
    if (this.worker.threadId !== -1) {
      const deadline = setTimeout(() => { void this.worker.terminate(); }, 100);
      this.worker.once("exit", () => clearTimeout(deadline));
      this.worker.postMessage({ id: 0 });
    }
  }
}
