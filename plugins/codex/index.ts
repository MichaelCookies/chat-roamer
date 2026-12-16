import { configHooks } from "../lib/config";
import { tomlFormat } from "./config";
import { ReaderIO, type SourceSearchOptions } from "../lib/reader";
import type { ConversationSummary } from "../../shared/types";
import { CodexArchiveInstance } from "./reader";
import { discoverCodexModels } from "./models";

let reader: CodexArchiveInstance;
function source(ctx: PluginContext) { return reader ??= new CodexArchiveInstance(new ReaderIO(ctx)); }
export function listConversations(ctx: PluginContext, options: { refresh?: boolean; live?: boolean }) { return source(ctx).listConversations(options); }
export async function scanSummaries(ctx: PluginContext, options: { refresh?: boolean }) {
  const { items } = await listConversations(ctx, options);
  return items.map(summary => ({ summary, stamp: `${summary.updatedAt}:${summary.sizeBytes}` }));
}
export function readDetail(ctx: PluginContext, id: string, options?: { live?: boolean }) { return source(ctx).getConversation(id, options); }
export function resolveDeepLink(ctx: PluginContext, input: string) { return source(ctx).resolveDeepLink(input); }
export function probeActivity(ctx: PluginContext, _id: string, summary: ConversationSummary) { return source(ctx).probeActivity(summary); }
export function searchConversations(ctx: PluginContext, query: string, options?: SourceSearchOptions) { return source(ctx).searchConversations(query, options); }

export function resolveAttachment(ctx: PluginContext, file: string, temp: string) {
  const normalize = (s: string) => s.replaceAll("\\", "/").replace(/\/$/, "");
  const name = normalize(file);
  const root = normalize(ctx.rootDir);
  const fold = (s: string) => ctx.envHints.platform === "win32" ? s.toLowerCase() : s;
  if (name.split("/").includes("..") || !/\.(?:png|jpe?g|webp|gif)$/i.test(name)) return null;
  if (fold(name).startsWith(fold(root) + "/")) {
    const relative = name.slice(root.length + 1);
    if (/^(?:attachments|visualizations)\//i.test(relative)) return { relative };
  }
  const clipboard = name.split("/").at(-1)!;
  if (fold(name) === fold(normalize(temp) + "/" + clipboard) && /^codex-clipboard-[0-9a-f-]{8,64}\./i.test(clipboard)) return { clipboard };
  return null;
}

export const { planHooks, planClientConnect, inspectClient } = configHooks(tomlFormat);

export function discoverModels(ctx: PluginContext) {
  return discoverCodexModels(ctx);
}

function buildCodexModelArgs(input: { targetModel?: string; targetEffort?: string; targetServiceTier?: string }): string[] {
  const args: string[] = [];
  if (input.targetModel) args.push("-m", input.targetModel);
  if (input.targetEffort) args.push("-c", `model_reasoning_effort=${input.targetEffort}`);
  if (input.targetServiceTier) args.push("-c", `service_tier=${input.targetServiceTier}`);
  return args;
}

export function buildWakePlan(
  ctx: PluginContext,
  mail: { targetConversationId: string; text: string; targetModel?: string; targetEffort?: string; targetServiceTier?: string },
) {
  const { targetConversationId: id, text } = mail;
  if (!id) return null;
  return {
    commandKey: ctx.manifest.cli!.commandKey,
    args: ["exec", "resume", "--skip-git-repo-check", ...buildCodexModelArgs(mail), id, "-"],
    stdinText: text,
    errors: ctx.manifest.cli!.errors ?? [],
  };
}

export function buildCreatePlan(
  ctx: PluginContext,
  input: { text: string; cwd?: string; targetModel?: string; targetEffort?: string; targetServiceTier?: string },
) {
  const args = ["exec", "--json", "--skip-git-repo-check"];
  if (input.cwd) args.push("-C", input.cwd);
  args.push(...buildCodexModelArgs(input), "-");
  return {
    commandKey: ctx.manifest.cli!.commandKey,
    args,
    stdinText: input.text,
    parseConversationIdMode: "codex_jsonl" as const,
    errors: ctx.manifest.cli!.errors ?? [],
  };
}
