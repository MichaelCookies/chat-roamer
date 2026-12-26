import type { ContextMail, Harness } from "../../shared/types";
import type { SourcePluginRegistry } from "../providers/registry";
import {
  CliSupervisor,
  createCliConversation,
  emitAutoCallbackOnDelivered,
  resolveCliCommand,
  resolveMailWorkspaceCwd,
  runCliCreate,
  type CliRunOptions,
} from "./context-cli";
import { ContextMailbox } from "./context-mailbox";
import { buildTargetActivityProbe } from "./mailbox-view";

export interface CollabTaskServiceOptions {
  registry: SourcePluginRegistry;
  mailbox?: ContextMailbox;
  cli?: CliSupervisor;
  cliCreateRunner?: (mail: ContextMail, options: CliRunOptions) => Promise<void>;
  wakeRunner?: (item: ContextMail) => Promise<void>;
  canWakeSource?: (source: Harness) => boolean;
  allowAutoCallback?: () => boolean;
  getCliTimeouts?: () => { idleTimeoutMs: number; hardTimeoutMs: number };
}

/**
 * L3 跨助手协作任务领域服务：
 * 统一托管 ContextMailbox、后台回复 CliSupervisor 与会话新建 CliSupervisor，
 * 供上层 HTTP REST 路由（L4:http-routes）、MCP 协议网关（L4:mcp-adapter）与 CLI（L4:cli）同级复用，
 * 彻底切断 HTTP 路由横向穿过 McpGateway 调任务生命周期的耦合。
 */
export class CollabTaskService {
  readonly registry: SourcePluginRegistry;
  readonly mailbox: ContextMailbox;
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
        host: this.registry.pluginHost,
        ...(opts ?? {}),
      }),
    );
    this.mailbox =
      options.mailbox ?? new ContextMailbox(undefined, options.registry.pluginHost);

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
          host: this.registry.pluginHost,
          probeActivityTimestamp: buildTargetActivityProbe(this.registry, mail),
        });
      });

    this.canWakeSource =
      options.canWakeSource ??
      ((source) =>
        Boolean(resolveCliCommand(source, undefined, this.registry.pluginHost)));

    const allowCallback = options.allowAutoCallback ?? (() => false);
    this.mailbox.onRunDelivered((settled) => {
      void emitAutoCallbackOnDelivered({
        settled,
        mailbox: this.mailbox,
        registry: this.registry,
        allowCallback,
      }).catch(() => undefined);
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

  executeCli(mail: ContextMail, options?: CliRunOptions): Promise<void> {
    return this.cli.run(mail, {
      ...this.getCliTimeouts?.(),
      ...(options ?? {}),
    });
  }

  getRunningTaskCount(): number {
    return this.cli.activeCount + this.createCli.activeCount;
  }

  async shutdown(): Promise<void> {
    await Promise.all([this.cli.shutdown(), this.createCli.shutdown()]);
  }
}
