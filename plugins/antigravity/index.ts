import { configHooks } from "../lib/config";
import { ReaderIO, type SourceSearchOptions } from "../lib/reader";
import type { ConversationSummary } from "../../shared/types";
import { AntigravityArchiveInstance } from "./reader";

let reader: AntigravityArchiveInstance;
function source(ctx: PluginContext) { return reader ??= new AntigravityArchiveInstance(new ReaderIO(ctx)); }
export function listConversations(ctx: PluginContext, options: { refresh?: boolean; live?: boolean }) { return source(ctx).listConversations(options); }
export async function scanSummaries(ctx: PluginContext, options: { refresh?: boolean }) {
  const { items } = await listConversations(ctx, options);
  return items.map(summary => ({ summary, stamp: `${summary.updatedAt}:${summary.sizeBytes}` }));
}
export function readDetail(ctx: PluginContext, id: string, options?: { live?: boolean }) { return source(ctx).getConversation(id, options); }
export function resolveDeepLink(ctx: PluginContext, input: string) { return source(ctx).resolveDeepLink(input); }
export function probeActivity(ctx: PluginContext, _id: string, summary: ConversationSummary) { return source(ctx).probeActivity(summary); }
export function searchConversations(ctx: PluginContext, query: string, options?: SourceSearchOptions) { return source(ctx).searchConversations(query, options); }

export const { planHooks, planClientConnect, inspectClient } = configHooks({ flat: true });

export function buildWakePlan(ctx: PluginContext, mail: { targetConversationId: string; text: string }) {
  const { targetConversationId: id, text } = mail;
  if (!id) return null;
  return { commandKey: ctx.manifest.cli!.commandKey, args: ["--conversation", id, "-p", text],
    errors: ctx.manifest.cli!.errors ?? [] };
}
