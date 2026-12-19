import fs from "node:fs";
import path from "node:path";
import { resolveCliCommand, type CliSupervisor } from "../core/cli-supervisor";
import { SCRATCH_WORKSPACE_DIRNAME } from "../shared/scratch-workspace";
import type { ContextMail, SourceCapabilities } from "../shared/types";
import { harness, normalizeCwd, type ContextMailbox } from "./mailbox";
import type { SourcePluginRegistry } from "./providers/registry";
export * from "../core/cli-supervisor";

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
