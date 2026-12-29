import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveCliCommand, type CliRunOptions, type CliSupervisor } from "../../core/cli-supervisor";
import { SCRATCH_WORKSPACE_DIRNAME } from "../../shared/scratch-workspace";
import type { ContextMail, SourceCapabilities } from "../../shared/types";
import { harness, normalizeCwd, type MailboxEngine } from "../../core/mailbox-engine";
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
    ch.kind === "cli" && ch.supportsCreate && !ch.createTransport && !ch.externalCreateSchemeTemplate && (!scratch || ch.supportsScratchWorkspace),
  );
}

const STALE_EMPTY_SCRATCH_TTL_MS = 24 * 3600_000;

/**
 * 仅回收超过 24 小时且完全为空（0 个文件/子项）的无工程临时子目录；
 * 含任何用户产物的目录严格保留，并使用 fs.rmdirSync 在内核层杜绝误删非空目录。
 */
export function pruneEmptyStaleScratchDirs(sourceScratchBase: string, nowMs = Date.now()): number {
  let removed = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sourceScratchBase, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const childDir = path.join(sourceScratchBase, entry.name);
    try {
      const stat = fs.statSync(childDir);
      if (nowMs - stat.mtimeMs <= STALE_EMPTY_SCRATCH_TTL_MS) continue;
      if (fs.readdirSync(childDir).length !== 0) continue;
      fs.rmdirSync(childDir);
      removed += 1;
    } catch {
      // 非空、正被占用或已移除时直接跳过
    }
  }
  return removed;
}

/** HTTP 和 MCP 都交给同一个新建任务监督器，ID 绑定和结算由信箱负责。 */
export async function createCliConversation(
  registry: SourcePluginRegistry,
  mailbox: MailboxEngine,
  supervisor: CliSupervisor,
  input: Record<string, unknown>,
  origin: ContextMail["origin"],
  customRunner: boolean,
  cliTimeouts?: Pick<CliRunOptions, "idleTimeoutMs" | "hardTimeoutMs">,
) {
  const host = registry.pluginHost;
  const targetSource = harness(input.targetSource, host);
  const caps = registry.capabilities(targetSource);
  // 未指定通道的旧客户端和 MCP 继续使用原命令行行为，不自动重发到别的通道。
  const channel = caps.channels?.find(ch => ch.id === input.createChannelId);
  if (input.createChannelId !== undefined && (!channel?.supportsCreate || channel.externalCreateSchemeTemplate ||
      (!channel.createTransport && channel.kind !== "cli"))) throw new Error("所选通道不支持直接新建对话");
  if (channel && ((!channel.supportsModelSelection && (input.targetModel || input.targetServiceTier)) ||
      (!channel.supportsEffortSelection && input.targetEffort))) throw new Error("所选通道不支持指定的模型参数");
  const protocolChannel = channel?.createTransport === "stdio-rpc" ? channel.id : undefined;
  if (!caps.supportsCreateConversation || (!protocolChannel && !supportsCliCreate(caps)) || !host.hasPermission(targetSource, "spawn_cli")) {
    throw new Error("当前选择的助手暂不支持直接新建对话");
  }
  if (!customRunner && !resolveCliCommand(targetSource, undefined, host)) {
    throw new Error("本地未检测到可用的命令行助手，请先确认已安装对应客户端");
  }
  if (input.targetStorageProfileId !== undefined && typeof input.targetStorageProfileId !== "string") {
    throw new Error("存储档案标识无效");
  }
  const extraEnv = registry.resolveStorageProfileEnv(targetSource, input.targetStorageProfileId);
  const taskId = randomUUID();
  let cwd: string;
  if (input.workspaceMode === "scratch") {
    if (!caps.supportsScratchWorkspace || !(channel ? channel.supportsScratchWorkspace : supportsCliCreate(caps, true))) {
      throw new Error("当前助手暂不支持无工程临时聊天模式，请选择工程目录");
    }
    const sourceScratchBase = path.join(registry.dataDir, SCRATCH_WORKSPACE_DIRNAME, targetSource);
    fs.mkdirSync(sourceScratchBase, { recursive: true });
    pruneEmptyStaleScratchDirs(sourceScratchBase);
    cwd = path.join(sourceScratchBase, taskId);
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
  const targetClientChannel = !channel || channel.kind === "cli" ? "cli" : channel.kind === "desktop" ? "desktop" : undefined;
  return mailbox.enqueueAndStartCreate(
    { ...input, id: taskId, targetSource, targetCwd: cwd, targetClientChannel },
    origin,
    (mail, onConversationId) =>
      supervisor.run(mail, {
        ...cliTimeouts,
        protocolChannel,
        cwd,
        extraEnv,
        host,
        onConversationId,
      }),
  );
}

/**
 * 后台无头 CLI 任务完成后的宿主自动回执：
 * 当发起方显式声明了 replyToSource + replyToConversationId（或同协作链存在唯一原地待命会话），
 * 且无头子进程因缺乏交互审批未能自行调用 roamer_ask 回传时，由宿主自动补投完成引用通知。
 */
export async function emitAutoCallbackOnDelivered(params: {
  settled: ContextMail;
  mailbox: MailboxEngine;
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
