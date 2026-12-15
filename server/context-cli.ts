import type { ContextMail } from "../shared/types";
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
