import { spawn, type ChildProcess } from "node:child_process";
import type { ProtocolCall, ProtocolPlan, ProtocolStep } from "../shared/cli-protocol";
import { safeCliSummary } from "./cli-output";
import { ExecutionInterrupted } from "./mailbox-runs";
import type { PluginHost } from "./plugin-host";

interface SessionOptions {
  host: PluginHost;
  source: string;
  command: string;
  prefixArgs: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  idleTimeoutMs: number;
  hardTimeoutMs: number;
  signal?: AbortSignal;
  userAbortSignal?: AbortSignal;
  onConversationId?: (id: string) => void;
  cancelled: () => Error;
  killTree: (child: ChildProcess) => void;
}

type Frame = { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: { message?: string } };
const MAX_FRAME_CHARS = 8 * 1024 * 1024;
const validMethod = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= 200;
function checkCall(call: ProtocolCall) {
  if (!validMethod(call?.method) || !call.params || typeof call.params !== "object" || Array.isArray(call.params)) {
    throw new Error("无效的协议请求");
  }
}

/** 一个受监管的 stdio JSON-RPC 进程只服务一个任务。协议字段和终态由插件解释。 */
export async function runProtocolSession(plan: ProtocolPlan, o: SessionOptions): Promise<void> {
  const { host, source } = o;
  if (!host.hasPermission(source, "spawn_cli") || !plan || plan.commandKey !== host.manifest(source)?.cli?.commandKey ||
      !Array.isArray(plan.args) || plan.args.some(v => typeof v !== "string" || v.includes("\0")) ||
      !validMethod(plan.completionMethod) || plan.first?.kind !== "request") throw new Error("无效或未授权的协议会话计划");
  checkCall(plan.first.call);
  if (o.userAbortSignal?.aborted) throw o.cancelled();
  if (o.signal?.aborted) throw new ExecutionInterrupted("服务正在退出");

  const child = spawn(o.command, [...o.prefixArgs, ...plan.args], {
    cwd: o.cwd, env: o.env, windowsHide: true, shell: false, detached: process.platform !== "win32", stdio: "pipe",
  });
  const closed = new Promise<number | null>(resolve => child.once("close", resolve));
  let fail!: (reason: Error) => void;
  const failure = new Promise<never>((_, reject) => { fail = reject; });
  child.once("error", () => fail(new Error("无法启动协议进程")));
  child.stdin.on("error", () => fail(new Error("协议输入管道已关闭")));
  child.stderr.on("error", () => fail(new Error("协议诊断管道已关闭")));
  child.stdout.on("error", () => fail(new Error("协议输出管道已关闭")));
  child.stderr.resume(); // 不把进程日志或会话内容回显给用户。
  let closedInput = false;
  let seq = 0;
  let step: ProtocolStep = plan.first;
  let stopReason: Error | undefined;
  let interruptId: number | undefined;
  let idle: NodeJS.Timeout | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let grace: NodeJS.Timeout | undefined;
  let handshake: NodeJS.Timeout | undefined;
  const write = (frame: object) => {
    if (closedInput || !child.stdin.writable) throw new Error("协议连接已关闭");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
  };
  const call = (message: ProtocolCall, id?: number) => {
    checkCall(message);
    write({ id, method: message.method, params: message.params });
  };
  function interrupt() {
    if (step.kind !== "wait" || interruptId !== undefined || closedInput) return;
    interruptId = ++seq;
    try { call(step.interrupt, interruptId); } catch { fail(stopReason!); }
  }
  function stop(reason: Error) {
    if (stopReason || closedInput) return;
    stopReason = reason;
    // 若启动请求刚发出，给它一次返回操作标识的机会，再精确中止，不向下一阶段继续发送。
    grace = setTimeout(() => fail(reason), 1800);
    interrupt();
  }
  const shutdown = () => stop(new ExecutionInterrupted("服务正在退出，请核对会话进度"));
  const cancel = () => stop(o.cancelled());
  const unwatch = host.onChange(id => {
    if (id === source) stop(new ExecutionInterrupted("插件已变更，请核对会话进度"));
  });
  const resetIdle = () => {
    clearTimeout(idle);
    if (o.idleTimeoutMs > 0) idle = setTimeout(() => stop(new ExecutionInterrupted("协议会话长时间没有进展", "idle")), o.idleTimeoutMs);
  };
  function request() {
    if (step.kind !== "request" || ++seq > 12) throw new Error("无效的协议握手步骤");
    if (stopReason) throw stopReason;
    if (!host.hasPermission(source, "spawn_cli")) throw new Error("协议会话权限已撤销");
    if (step.before) call(step.before);
    call(step.call, seq);
    handshake = setTimeout(() => fail(new Error("协议握手超时")), 15_000);
  }

  const early: Frame[] = [];
  async function handle(frame: Frame): Promise<boolean> {
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) throw new Error("无效的协议消息");
    if (frame.method !== undefined && frame.id !== undefined) {
      // 不能以宿主身份自动同意客户端发来的审批、工具调用等反向请求。
      write({ id: frame.id, error: { code: -32601, message: "Unsupported client request" } });
      stop(new ExecutionInterrupted("对话需要客户端交互，请在原客户端中确认"));
      return false;
    }
    const waiting = step.kind === "wait";
    if (frame.method !== undefined) {
      if (frame.method !== plan.completionMethod) return false;
      if (!waiting) {
        if (early.length >= 8) throw new Error("协议终态通知过多");
        early.push(frame);
        return false;
      }
    } else {
      if (interruptId !== undefined && frame.id === interruptId) return false;
      if (waiting || frame.id !== seq) return false;
      clearTimeout(handshake);
      if (frame.error) throw new Error(safeCliSummary(String(frame.error.message || "协议请求失败")));
      if (!("result" in frame)) throw new Error("协议请求缺少响应结果");
    }
    if (step.kind !== "request" && step.kind !== "wait") throw new Error("协议状态无效");
    if (!host.hasPermission(source, "spawn_cli")) throw new Error("协议会话权限已撤销");
    const next = await host.invoke<ProtocolStep>(source, "advanceProtocol", step.state, waiting ? frame.params : frame.result);
    if (closedInput) return false;
    if (next?.kind === "failed") throw new Error(safeCliSummary(String(next.message || "对话执行失败")));
    if (waiting) {
      if (next?.kind === "ignore") return false;
      if (next?.kind !== "complete") throw new Error("无效的协议终态");
      return true;
    }
    step = next;
    if (next?.kind === "request") request();
    else if (next?.kind === "wait") {
      if (typeof next.conversationId !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,199}$/i.test(next.conversationId)) {
        throw new Error("无效的协议会话标识");
      }
      checkCall(next.interrupt);
      o.onConversationId?.(next.conversationId);
      if (stopReason) interrupt();
      for (const notice of early) if (await handle(notice)) return true;
      early.length = 0;
    } else throw new Error("无效的协议响应步骤");
    return false;
  }

  async function pump() {
    request();
    child.stdout.setEncoding("utf8");
    let buffer = "";
    for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
      if (closedInput) return;
      resetIdle();
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      if (buffer.length > MAX_FRAME_CHARS) throw new Error("协议响应超出限制");
      for (const line of lines) {
        if (closedInput) return;
        if (line.length > MAX_FRAME_CHARS) throw new Error("协议响应超出限制");
        if (!line.trim()) continue;
        let frame: Frame;
        try { frame = JSON.parse(line); } catch { throw new Error("无法解析协议响应"); }
        if (await handle(frame)) return;
      }
    }
    throw new Error("协议进程在确认完成前退出，请核对会话进度");
  }

  o.signal?.addEventListener("abort", shutdown, { once: true });
  o.userAbortSignal?.addEventListener("abort", cancel, { once: true });
  resetIdle();
  if (o.hardTimeoutMs > 0) deadline = setTimeout(() => stop(new ExecutionInterrupted("协议会话已达运行时限", "hard_cap")), o.hardTimeoutMs);
  try {
    await Promise.race([pump(), failure]);
  } catch (error) {
    throw stopReason ?? error;
  } finally {
    closedInput = true;
    clearTimeout(grace);
    clearTimeout(handshake);
    clearTimeout(idle);
    clearTimeout(deadline);
    unwatch();
    o.signal?.removeEventListener("abort", shutdown);
    o.userAbortSignal?.removeEventListener("abort", cancel);
    child.stdout.resume();
    child.stdin.end();
    // 结束通知不代表写入权已经释放。等待独占子进程正常退出，只有异常超时才终止进程树。
    let forced = false;
    const force = setTimeout(() => { forced = true; o.killTree(child); }, 3500);
    // 子进程退出后，继承管道的后代也可能让 close 永不到达。不能无限阻塞网关退出。
    let cutoff: NodeJS.Timeout | undefined;
    const code = await Promise.race([closed, new Promise<undefined>(resolve => {
      cutoff = setTimeout(() => resolve(undefined), 5000);
    })]);
    clearTimeout(force);
    clearTimeout(cutoff);
    if (code === undefined) {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
    }
    if ((forced || code !== 0) && !stopReason) stopReason = new Error("协议进程未正常退出，请核对会话进度");
  }
  if (stopReason) throw stopReason;
}
