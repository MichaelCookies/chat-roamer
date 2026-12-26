import { formatClaudeModelName } from "../lib/model-names";
import { configHooks } from "../lib/config";
import { ReaderIO, type SourceSearchOptions } from "../lib/reader";
import type { ConversationSummary } from "../../shared/types";
import { ClaudeArchiveInstance } from "./reader";
import { discoverClaudeModels } from "./models";

let reader: ClaudeArchiveInstance;
function source(ctx: PluginContext) { return reader ??= new ClaudeArchiveInstance(new ReaderIO(ctx)); }
export function listConversations(ctx: PluginContext, options: { refresh?: boolean; live?: boolean }) { return source(ctx).listConversations(options); }
export async function scanSummaries(ctx: PluginContext, options: { refresh?: boolean }) {
  const { items } = await listConversations(ctx, options);
  return items.map(summary => ({ summary, stamp: `${summary.updatedAt}:${summary.sizeBytes}` }));
}
export function readDetail(ctx: PluginContext, id: string, options?: { live?: boolean }) { return source(ctx).getConversation(id, options); }
export function resolveDeepLink(ctx: PluginContext, input: string) { return source(ctx).resolveDeepLink(input); }
export function probeActivity(ctx: PluginContext, _id: string, summary: ConversationSummary) { return source(ctx).probeActivity(summary); }
export function searchConversations(ctx: PluginContext, query: string, options?: SourceSearchOptions) { return source(ctx).searchConversations(query, options); }

export const { planHooks, planClientConnect, inspectClient } = configHooks({ typed: true });

export async function discoverModels(ctx: PluginContext, lookup?: { modelIds: string[] }) {
  if (lookup) return lookup.modelIds.map(id => ({ id, ...formatClaudeModelName(id) }));
  return { ...await discoverClaudeModels(ctx), resolvesModelIds: true };
}

function buildClaudeModelArgs(input: { targetModel?: string; targetEffort?: string }): string[] {
  const args: string[] = [];
  if (input.targetModel) args.push("--model", input.targetModel);
  if (input.targetEffort) args.push("--effort", input.targetEffort);
  return args;
}

export function buildWakePlan(
  ctx: PluginContext,
  mail: { targetConversationId: string; text: string; targetModel?: string; targetEffort?: string },
) {
  const { targetConversationId: id, text } = mail;
  if (!id) return null;
  return {
    commandKey: ctx.manifest.cli!.commandKey,
    args: ["--resume", id, ...buildClaudeModelArgs(mail), "-p"],
    stdinText: text,
    errors: ctx.manifest.cli!.errors ?? [],
  };
}

export const CLAUDE_CLI_OUTPUT_SPEC = {
  jsonIdFields: ["session_id", "conversation_id"],
};

export function buildCreatePlan(
  ctx: PluginContext,
  input: { text: string; cwd?: string; targetModel?: string; targetEffort?: string },
) {
  const sessionId = crypto.randomUUID();
  return {
    commandKey: ctx.manifest.cli!.commandKey,
    args: ["-p", "--session-id", sessionId, ...buildClaudeModelArgs(input)],
    stdinText: input.text,
    preallocatedConversationId: sessionId,
    errors: ctx.manifest.cli!.errors ?? [],
  };
}
