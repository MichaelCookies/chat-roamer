import path from "node:path";
import { PluginHost } from "../../core/plugin-host";
import { PluginInstaller, type GithubOptions } from "../../core/plugin-installer";
import { MailboxEngine } from "../../core/mailbox-engine";
import { mailTarget } from "../../core/mail-address";
import { CliSupervisor, resolveCliCommand } from "../../core/cli-supervisor";
import type { SendModePreference } from "../../shared/types";
import { resolveAppDataDir } from "../env";
import { BUILTIN_SOURCE_PLUGINS } from "../providers/builtin";
import { SourcePluginRegistry } from "../providers/registry";
import { probeConversationActivityForMcp, type McpExecutionScope } from "./archive-query-service";
import { resolveMailWorkspaceCwd } from "./context-cli";
import { McpConfigStore } from "./mcp-config";

/** 本机无头领域实例（供 CLI 与脚本使用），复用来源、信箱和查询领域服务，不创建 HTTP/MCP 监听器。 */
export class ChatRoamerCore {
  readonly host: PluginHost;
  readonly registry: SourcePluginRegistry;
  readonly installer: PluginInstaller;
  readonly mailbox: MailboxEngine;
  private readonly cli = new CliSupervisor();
  private readonly config: McpConfigStore;

  constructor(options: { dataDir?: string; env?: NodeJS.ProcessEnv; githubOptions?: GithubOptions } = {}) {
    const dataDir = path.resolve(options.dataDir ?? resolveAppDataDir());
    const env = { ...(options.env ?? process.env), ARCHIVE_DATA_DIR: dataDir };
    this.host = new PluginHost({ dataDir });
    this.registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, { dataDir, pluginHost: this.host, env });
    this.installer = new PluginInstaller(this.host, options.githubOptions);
    this.mailbox = new MailboxEngine(dataDir, this.host);
    this.config = new McpConfigStore(dataDir);
  }

  scope(): McpExecutionScope {
    return {
      registry: this.registry,
      allowedSourceIds: this.registry
        .listPlugins()
        .filter((p) => this.host.hasPermission(p.id, "read_sessions"))
        .map((p) => p.id),
      privacy: { allowArchived: true, allowInternal: false, allowThoughts: true },
    };
  }

  async detail(raw: string, source?: string) {
    const selected = this.registry
      .getAllEnabledInstances()
      .filter((i) => !source || source === i.sourceId);
    for (const instance of selected) {
      const prefixes = this.registry.capabilities(instance.sourceId).deepLinkPrefixes ?? [];
      const prefix = prefixes.find((p) => raw.toLowerCase().startsWith(p.toLowerCase()));
      if (raw.includes("://") && !prefix && !source) continue;
      const detail =
        (await instance.getConversation(raw)) ??
        (prefix && (await instance.getConversation(raw.slice(prefix.length))));
      if (detail) return detail;
    }
    throw new Error(`在启用且获准读取的数据源中找不到会话 ${raw}`);
  }

  async send(raw: string, content: string, mode: SendModePreference = "auto") {
    const collaborators = this.host.collaborators();
    const source = raw.includes("://")
      ? collaborators.find((p) =>
          p.sourceCapabilities?.deepLinkPrefixes?.some((prefix) =>
            raw.toLowerCase().startsWith(prefix.toLowerCase()),
          ),
        )?.id
      : raw.split(":", 1)[0];
    if (!source || !raw.includes(":")) {
      throw new Error("目标应为 source:id 或已注册的会话链接");
    }
    const target = mailTarget(
      {
        targetSource: source,
        targetConversationId: raw.includes("://") ? raw : raw.slice(source.length + 1),
      },
      false,
      this.host,
    );
    const payload = {
      ...target,
      content,
      deliveryMode: mode === "next" ? ("next_prompt" as const) : ("wake_on_stop" as const),
    };
    const queue = () => this.mailbox.enqueue(payload, "web");
    if (mode === "next" || this.mailbox.isTargetStandby(target)) return queue();
    if (mode === "auto" && !this.config.getConfig().allowAutoWake) return queue();
    const probe = this.host.hasPermission(source, "live_status")
      ? await probeConversationActivityForMcp(this.scope(), source, target.targetConversationId!)
      : undefined;
    const blocked =
      probe?.status === "busy" || (await this.mailbox.hasUnresolvedReviewForTarget(target));
    if (
      mode === "auto" &&
      (blocked ||
        probe?.status !== "idle" ||
        !this.registry.canWake(source, probe.clientChannel) ||
        !resolveCliCommand(source, undefined, this.host))
    ) {
      return queue();
    }
    if (blocked) throw new Error("目标正在运行或存在待核对的投递");
    const input = await this.registry.withChannel(
      { ...payload, targetClientChannel: probe?.clientChannel },
      true,
    );
    if (!resolveCliCommand(source, undefined, this.host)) {
      throw new Error("目标客户端 CLI 不可用");
    }
    const mail = await this.mailbox.enqueueAndStartRun(input, "web", async (item) => {
      const [cwd, extraEnv] = await Promise.all([
        resolveMailWorkspaceCwd(this.registry, item),
        this.registry.resolveConversationResumeEnv(item.targetSource, item.targetConversationId),
      ]);
      await this.cli.run(item, { cwd, extraEnv, host: this.host });
    });
    await this.mailbox.drainExecutions();
    return (await this.mailbox.list()).find((item) => item.id === mail.id) ?? mail;
  }

  async dispose() {
    try {
      await this.cli.shutdown();
      await this.mailbox.drainExecutions();
    } finally {
      this.host.dispose();
    }
  }
}
