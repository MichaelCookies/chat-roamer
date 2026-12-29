export { buildNativeCreatePlan, advanceProtocol } from "./interactive";
import { configHooks } from "../lib/config";
import { tomlFormat } from "./config";
import { ReaderIO, type SourceSearchOptions } from "../lib/reader";
import type { ConversationSummary } from "../../shared/types";
import { CodexArchiveInstance } from "./reader";
import { discoverCodexModels, formatCodexModelName } from "./models";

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

export async function renameConversation(ctx: PluginContext, id: string, title: string) {
  if (!ctx.cli?.queryCli) throw new Error("Codex CLI 不支持应用服务器改名");
  const conversationId = typeof id === "string" ? id.trim() : "";
  const name = typeof title === "string" ? title.trim() : "";
  if (!conversationId || !name) throw new Error("会话 ID 和标题不能为空");
  const result = await ctx.cli.queryCli({
    commandKey: ctx.manifest.cli!.commandKey,
    args: ["app-server", "--listen", "stdio://"],
    stdinMessages: [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
        clientInfo: { name: "chat_roamer", title: "ChatRoamer", version: "1.3.2" }, capabilities: null,
      } }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "thread/name/set", params: { threadId: conversationId, name } }),
    ],
    stopOnJsonId: 2,
    timeoutMs: 8000,
  });
  if (!result.ok) throw new Error(result.error || result.stderr || "Codex 改名命令失败");
  const response = result.stdout.split(/\r?\n/).map(line => {
    try { return JSON.parse(line) as Record<string, unknown>; } catch { return null; }
  }).find(item => item && item.id === 2);
  if (!response) throw new Error("Codex 改名未返回确认结果");
  if (response.error) {
    const errorObject = response.error && typeof response.error === "object" ? response.error as Record<string, unknown> : undefined;
    const message = typeof errorObject?.message === "string" ? errorObject.message : "Codex 改名被拒绝";
    throw new Error(message);
  }
  return { id: conversationId, title: name };
}

export async function discoverModels(ctx: PluginContext, lookup?: { modelIds: string[] }) {
  if (lookup) return lookup.modelIds.map(id => ({ id, ...formatCodexModelName(id) }));
  return { ...await discoverCodexModels(ctx), resolvesModelIds: true };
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
  mail: { targetConversationId: string; text: string; wantReply?: boolean; targetModel?: string; targetEffort?: string; targetServiceTier?: string },
) {
  const { targetConversationId: id, text } = mail;
  if (!id) return null;
  return {
    commandKey: ctx.manifest.cli!.commandKey,
    nativeQueueOnRejection: true,
    args: ["exec", "resume", "--skip-git-repo-check", ...(mail.wantReply ? ["--json"] : []), ...buildCodexModelArgs(mail), id, "-"],
    ...(mail.wantReply ? { parseReply: true } : {}),
    stdinText: text,
    errors: ctx.manifest.cli!.errors ?? [],
  };
}

// 仅接受同一线程在恢复阶段被拒绝的诊断，不按翻译后的错误或一般锁冲突重发。
export function buildNativeQueuePlan(
  ctx: PluginContext,
  input: { targetConversationId: string; text: string; exitCode: number; diagnostic: string },
) {
  const { targetConversationId: id, text, exitCode, diagnostic } = input;
  const rejected = /^Error: thread\/resume: thread\/resume failed: thread ([\w.-]+) already has an active writer \(code -32600\)$/.exec(diagnostic);
  if (exitCode !== 1 || !id || rejected?.[1] !== id || !text.trim()) return null;
  // queue --message 不把 '-' 解释成 stdin；不能截掉引用、链信息或将长提示词塞进命令行。
  if (text.length > 4096) throw new Error("消息过长，未交给原生队列。请在原窗口继续，或释放会话后重试。");
  return { commandKey: ctx.manifest.cli!.commandKey, args: ["queue", "--thread", id, "--message", text] };
}

export function parseNativeQueueReceipt(
  _ctx: PluginContext,
  input: { targetConversationId: string; stdout: string },
) {
  const match = /^Queued message ([\w-]+) for thread ([\w.-]+)\.$/.exec(input.stdout.trim());
  return match && match[2] === input.targetConversationId ? { queueId: match[1] } : null;
}

export const CODEX_CLI_OUTPUT_SPEC = {
  jsonIdFields: ["thread_id"],
};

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
    outputParse: CODEX_CLI_OUTPUT_SPEC,
    parseReply: true,
    errors: ctx.manifest.cli!.errors ?? [],
  };
}

/** exec 的 item_N 只在本进程有效。仅接收一个完整、成功的轮次和明确标为最终回答的正文。 */
export function parseCliReply(_ctx: PluginContext, stdout: string) {
  let conversationId: string | undefined;
  let phase: "init" | "ready" | "running" | "done" = "init";
  let text: string | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let frame;
    try { frame = JSON.parse(line); } catch { return null; }
    if (!frame || typeof frame.type !== "string" || frame.error || phase === "done") return null;
    if (frame.type === "thread.started") {
      if (phase !== "init" || typeof frame.thread_id !== "string" || !frame.thread_id) return null;
      conversationId = frame.thread_id;
      phase = "ready";
    } else if (frame.type === "turn.started") {
      if (phase !== "ready") return null;
      phase = "running";
    } else if (frame.type === "item.completed" && frame.item?.type === "agent_message" && frame.item.phase === "final_answer") {
      if (phase !== "running" || text !== undefined || typeof frame.item.text !== "string") return null;
      text = frame.item.text;
    } else if (frame.type === "turn.completed") {
      if (phase !== "running" || (frame.status != null && frame.status !== "completed")) return null;
      phase = "done";
    } else if (frame.type === "error" || frame.type === "turn.failed" || frame.type === "turn.interrupted") return null;
  }
  return phase === "done" && conversationId && text?.trim() ? { conversationId, text } : null;
}
