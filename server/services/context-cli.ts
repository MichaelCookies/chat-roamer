import fs from "node:fs";
import path from "node:path";
import { resolveCliCommand, type CliSupervisor } from "../../core/cli-supervisor";
import { SCRATCH_WORKSPACE_DIRNAME } from "../../shared/scratch-workspace";
import type { ContextMail, SourceCapabilities } from "../../shared/types";
import { harness, normalizeCwd, type ContextMailbox } from "./context-mailbox";
import type { SourcePluginRegistry } from "../providers/registry";
export * from "../../core/cli-supervisor";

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

export function supportsCliCreate(caps: SourceCapabilities, scratch = false): boolean {
  if (!caps.supportsCreateConversation || (scratch && !caps.supportsScratchWorkspace)) return false;
  return !caps.channels?.length || caps.channels.some(ch =>
    ch.kind === "cli" && ch.supportsCreate && !ch.externalCreateSchemeTemplate && (!scratch || ch.supportsScratchWorkspace),
  );
}

/** HTTP 和 MCP 都交给同一个新建任务监督器，ID 绑定和结算由信箱负责。 */
export async function createCliConversation(
  registry: SourcePluginRegistry,
  mailbox: ContextMailbox,
  supervisor: CliSupervisor,
  input: Record<string, unknown>,
  origin: ContextMail["origin"],
  customRunner: boolean,
) {
  const host = registry.pluginHost;
  const targetSource = harness(input.targetSource, host);
  const caps = registry.capabilities(targetSource);
  if (!supportsCliCreate(caps) || !host.hasPermission(targetSource, "spawn_cli")) {
    throw new Error("当前选择的助手暂不支持直接新建对话");
  }
  if (!customRunner && !resolveCliCommand(targetSource, undefined, host)) {
    throw new Error("本地未检测到可用的命令行助手，请先确认已安装对应客户端");
  }
  if (input.targetStorageProfileId !== undefined && typeof input.targetStorageProfileId !== "string") {
    throw new Error("存储档案标识无效");
  }
  const extraEnv = registry.resolveStorageProfileEnv(targetSource, input.targetStorageProfileId);
  let cwd: string;
  if (input.workspaceMode === "scratch") {
    if (!supportsCliCreate(caps, true)) throw new Error("当前助手暂不支持无工程临时聊天模式，请选择工程目录");
    cwd = path.join(registry.dataDir, SCRATCH_WORKSPACE_DIRNAME, targetSource);
    fs.mkdirSync(cwd, { recursive: true });
  } else {
    if (input.workspaceMode !== undefined && input.workspaceMode !== "bound") throw new Error("工作区模式无效");
    const raw = typeof input.targetCwd === "string" ? input.targetCwd.trim() : "";
    if (!raw) throw new Error("请先选择工作目录");
    normalizeCwd(raw);
    cwd = path.resolve(raw);
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error("目标工作目录不存在，请重新选择");
    }
  }
  return mailbox.enqueueAndStartCreate(
    { ...input, targetSource, targetCwd: cwd, targetClientChannel: "cli" },
    origin,
    (mail, onConversationId) => supervisor.run(mail, { cwd, extraEnv, host, onConversationId }),
  );
}

/**
 * 后台无头 CLI 任务完成后的宿主自动回执：
 * 当发起方显式声明了 replyToSource + replyToConversationId（或同协作链存在唯一原地待命会话），
 * 且无头子进程因缺乏交互审批未能自行调用 archive_enqueue_context 回传时，由宿主自动补投完成引用通知。
 */
export async function emitAutoCallbackOnDelivered(params: {
  settled: ContextMail;
  mailbox: ContextMailbox;
  registry: SourcePluginRegistry;
  allowCallback: () => boolean;
}): Promise<void> {
  const { settled, mailbox, registry, allowCallback } = params;
  if (!allowCallback() || !settled.targetConversationId || settled.hopCount >= settled.maxHops) {
    return;
  }
  let replySource = settled.replyToSource;
  let replyConvId = settled.replyToConversationId;
  if (!replySource || !replyConvId) {
    const standbys = mailbox
      .listStandbySessions()
      .filter(
        (s) =>
          Boolean(s.conversationId) &&
          !(s.source === settled.targetSource && s.conversationId?.toLowerCase() === settled.targetConversationId?.toLowerCase()),
      );
    if (standbys.length === 1 && settled.origin === "mcp") {
      replySource = standbys[0].source;
      replyConvId = standbys[0].conversationId;
    }
  }
  if (!replySource || !replyConvId) return;

  const recentItems = await mailbox.list();
  const createdMs = Date.parse(settled.createdAt);
  const alreadyReplied = recentItems.some(
    (m) =>
      m.id !== settled.id &&
      m.chainId === settled.chainId &&
      m.targetSource === replySource &&
      m.targetConversationId?.toLowerCase() === replyConvId!.toLowerCase() &&
      (!Number.isFinite(createdMs) || Date.parse(m.createdAt) >= createdMs),
  );
  if (alreadyReplied) return;

  const inst = registry.getEnabledInstance(settled.targetSource);
  const detail = await inst?.getConversation(settled.targetConversationId, { live: true }).catch(() => null);
  const turnCount = Math.max(1, detail?.stats?.turnCount ?? 1);
  const title = detail?.title || settled.targetTitle || settled.targetConversationId;
  const sourceName = registry.pluginHost.manifest(settled.targetSource)?.name || settled.targetSource;

  await mailbox.enqueue(
    {
      targetSource: replySource,
      targetConversationId: replyConvId,
      deliveryMode: "next_prompt",
      chainId: settled.chainId,
      hopCount: Math.min(settled.maxHops, settled.hopCount + 1),
      maxHops: settled.maxHops,
      originLabel: `来自 ${sourceName}（后台完成回执）`,
      content: `${sourceName} 后台任务已完成执行（第 ${turnCount} 轮），请通过参考对话读取完整输出。`,
      references: [
        {
          source: settled.targetSource,
          conversationId: settled.targetConversationId,
          title,
          turns: [turnCount],
        },
      ],
    },
    "mcp",
  );
}
