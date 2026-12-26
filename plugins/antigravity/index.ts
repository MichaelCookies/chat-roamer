import { configHooks } from "../lib/config";
import { ReaderIO, type SourceSearchOptions } from "../lib/reader";
import type { ConversationSummary } from "../../shared/types";
import { AntigravityArchiveInstance } from "./reader";
import { discoverAntigravityModels, resolveAgyModelArg, resolveAgyModelOption } from "./models";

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

export async function discoverModels(ctx: PluginContext, lookup?: { modelIds: string[] }) {
  if (lookup) return lookup.modelIds.map(resolveAgyModelOption);
  return { ...await discoverAntigravityModels(ctx), resolvesModelIds: true };
}

function buildAgyModelArgs(input: { targetModel?: string; targetEffort?: string }): string[] {
  const model = resolveAgyModelArg(input.targetModel, input.targetEffort);
  if (model) return ["--model", model];
  const effort = input.targetEffort?.trim().toLowerCase();
  return effort ? ["--effort", effort] : [];
}

export function buildWakePlan(
  ctx: PluginContext,
  mail: { targetConversationId: string; text: string; targetModel?: string; targetEffort?: string },
) {
  const { targetConversationId: id, text } = mail;
  if (!id) return null;
  return {
    commandKey: ctx.manifest.cli!.commandKey,
    args: ["--conversation", id, ...buildAgyModelArgs(mail), "-p"],
    stdinText: text,
    errors: ctx.manifest.cli!.errors ?? [],
  };
}

export const AGY_CLI_OUTPUT_SPEC = {
  jsonIdFields: ["conversation_id", "session_id", "result.conversation_id", "result.session_id"],
  jsonEvents: [
    { event: "init" },
    { event: "system", subtype: "init" },
    { event: "result" },
  ],
  allowBareResultObject: true,
  checkJsonError: true,
  strictConsistentId: true,
  plainTextIdPrefixes: ["conversation", "session", "trajectory"],
};

export function buildCreatePlan(
  ctx: PluginContext,
  input: { text: string; cwd?: string; targetModel?: string; targetEffort?: string },
) {
  return {
    commandKey: ctx.manifest.cli!.commandKey,
    args: [...buildAgyModelArgs(input), "--output-format", "stream-json", "-p"],
    stdinText: input.text,
    outputParse: AGY_CLI_OUTPUT_SPEC,
    errors: ctx.manifest.cli!.errors ?? [],
  };
}
