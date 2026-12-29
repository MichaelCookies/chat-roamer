import type { ContextMail, Harness } from "../../shared/types";
import type { SourcePluginRegistry } from "../providers/registry";
import {
  CliSupervisor,
  createCliConversation,
  resolveCliCommand,
  resolveMailWorkspaceCwd,
  runCliCreate,
  type CliRunOptions,
} from "./context-cli";
import { MailboxEngine, mailText } from "../../core/mailbox-engine";
import type { NativeQueueReceipt } from "../../core/mailbox-runs";
import type { NativeQueuePlan } from "../../core/plugin-toolbox";
import { CliResumeFailure } from "../../core/cli-output";
import { buildTargetActivityProbe } from "./mailbox-view";

export interface CollabTaskServiceOptions {
  registry: SourcePluginRegistry;
  mailbox?: MailboxEngine;
  cli?: CliSupervisor;
  cliCreateRunner?: (mail: ContextMail, options: CliRunOptions) => Promise<void>;
  wakeRunner?: (item: ContextMail) => Promise<void>;
  canWakeSource?: (source: Harness) => boolean;
  allowAutoCallback?: (task: Readonly<ContextMail>) => boolean;
  getCliTimeouts?: () => { idleTimeoutMs: number; hardTimeoutMs: number };
}

/**
 * L3 跨助手协作任务领域服务：
 * 统一托管 MailboxEngine、后台回复 CliSupervisor 与会话新建 CliSupervisor，
 * 供上层 HTTP REST 路由（L4:http-routes）、MCP 协议网关（L4:mcp-adapter）与 CLI（L4:cli）同级复用，
 * 彻底切断 HTTP 路由横向穿过 McpGateway 调任务生命周期的耦合。
 */
export class CollabTaskService {
  readonly registry: SourcePluginRegistry;
  readonly mailbox: MailboxEngine;
  readonly cli: CliSupervisor;
  cliCreateRunner?: CollabTaskServiceOptions["cliCreateRunner"];
  readonly createCli: CliSupervisor;
  readonly wakeRunner: (item: ContextMail) => Promise<void>;
  readonly canWakeSource: (source: Harness) => boolean;
  private readonly getCliTimeouts?: CollabTaskServiceOptions["getCliTimeouts"];

  constructor(options: CollabTaskServiceOptions) {
    this.registry = options.registry;
    this.getCliTimeouts = options.getCliTimeouts;
    this.cli = options.cli ?? new CliSupervisor();
    this.cliCreateRunner = options.cliCreateRunner;
    this.createCli = new CliSupervisor((mail, opts) =>
      (this.cliCreateRunner ?? runCliCreate)(mail, {
        ...this.getCliTimeouts?.(),
        ...opts,
        host: this.registry.pluginHost,
      }),
    );
    this.mailbox =
      options.mailbox ?? new MailboxEngine(this.registry.dataDir, this.registry.pluginHost);

    this.wakeRunner =
      options.wakeRunner ??
      (async (mail) => {
        const [cwd, extraEnv] = await Promise.all([
          resolveMailWorkspaceCwd(this.registry, mail),
          this.registry.resolveConversationResumeEnv(
            mail.targetSource,
            mail.targetConversationId,
          ),
        ]);
        await this.executeCli(mail, {
          cwd,
          extraEnv,
          probeActivityTimestamp: buildTargetActivityProbe(this.registry, mail),
        });
      });

    this.canWakeSource =
      options.canWakeSource ??
      ((source) =>
        Boolean(resolveCliCommand(source, undefined, this.registry.pluginHost)));

    const allowCallback = options.allowAutoCallback ?? (() => false);
    this.mailbox.setReceiptPlanner(task => {
      if (!task.replyToSource || !allowCallback(task)) return;
      const host = this.registry.pluginHost;
      if (!host.isEnabled(task.replyToSource) || !host.manifest(task.replyToSource)?.sourceCapabilities?.supportsCollaboration) return;
      if (task.replyToSource === task.targetSource && task.replyToConversationId === task.targetConversationId) return;
      return `任务 ${task.id} 的后台进程已结束。请用 roamer_task 查询该任务的结果。`;
    });
  }

  isTaskRunning(mailId: string): boolean {
    return this.cli.isRunning(mailId) || this.createCli.isRunning(mailId);
  }

  abortRunningTask(mailId: string): boolean {
    const abortedReply = this.cli.abort(mailId);
    const abortedCreate = this.createCli.abort(mailId);
    return abortedReply || abortedCreate;
  }

  createConversation(
    input: Record<string, unknown>,
    origin: ContextMail["origin"],
  ) {
    return createCliConversation(
      this.registry,
      this.mailbox,
      this.createCli,
      input,
      origin,
      Boolean(this.cliCreateRunner),
      this.getCliTimeouts?.(),
    );
  }

  executeCli(mail: ContextMail, options?: Omit<CliRunOptions, "host">): Promise<void> {
    return this.cli.run(mail, {
      ...this.getCliTimeouts?.(),
      ...options,
      host: this.registry.pluginHost,
    });
  }

  /** 只有原插件能确认恢复请求未被执行；宿主只允许一次交接，不把未知结果当作可重试。 */
  async executeWithNativeFallback(
    mail: ContextMail,
    options?: Omit<CliRunOptions, "host">,
  ): Promise<void | NativeQueueReceipt> {
    const { targetSource: source, targetConversationId } = mail;
    const host = this.registry.pluginHost;
    try {
      await this.executeCli(mail, options);
    } catch (error) {
      if (!(error instanceof CliResumeFailure) || !targetConversationId || !host.hasPermission(source, "spawn_cli")) throw error;
      const plan = await host.invoke<NativeQueuePlan | null>(source, "buildNativeQueuePlan", {
        targetConversationId, text: mailText(mail), exitCode: error.exitCode, diagnostic: error.diagnostic,
      });
      if (!plan) throw error;
      if (!Array.isArray(plan.args) || !plan.args.length || plan.args.some(v => typeof v !== "string" || v.includes("\0"))) {
        throw new Error("原生队列投递计划无效");
      }
      if (options?.signal?.aborted || options?.userAbortSignal?.aborted) throw error;
      const result = await this.registry.queryCli(source, {
        commandKey: plan.commandKey, args: plan.args, timeoutMs: 15_000,
      }, options);
      const receipt = result.ok && result.exitCode === 0
        ? await host.invoke<{ queueId: string } | null>(source, "parseNativeQueueReceipt", {
            targetConversationId, stdout: result.stdout,
          }).catch(() => null)
        : null;
      if (!receipt || typeof receipt.queueId !== "string" || !receipt.queueId.trim() || receipt.queueId.length > 256) {
        throw new Error("未能确认原生队列是否接收消息，请先核对原会话再决定是否重发。");
      }
      return { kind: "native_queued", queueId: receipt.queueId };
    }
  }

  getRunningTaskCount(): number {
    return this.cli.activeCount + this.createCli.activeCount;
  }

  async shutdown(): Promise<void> {
    await Promise.all([this.cli.shutdown(), this.createCli.shutdown()]);
  }
}
