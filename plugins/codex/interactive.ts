import type { ProtocolPlan, ProtocolStep } from "../../shared/cli-protocol";

interface CreateInput {
  text: string;
  cwd: string;
  targetModel?: string;
  targetEffort?: string;
  targetServiceTier?: string;
}

type State =
  | { stage: "initialize" | "open"; input: CreateInput }
  | { stage: "start"; threadId: string }
  | { stage: "running"; threadId: string; turnId: string };

export function buildNativeCreatePlan(ctx: PluginContext, input: CreateInput): ProtocolPlan {
  return {
    commandKey: ctx.manifest.cli!.commandKey,
    args: ["app-server", "--listen", "stdio://"],
    completionMethod: "turn/completed",
    first: {
      kind: "request",
      call: { method: "initialize", params: {
        clientInfo: { name: "chat_roamer", title: "ChatRoamer", version: ctx.manifest.version },
        capabilities: { experimentalApi: false },
      } },
      state: { stage: "initialize", input } satisfies State,
    },
  };
}

const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,199}$/i.test(value);

// 每次调用只消费一个响应或终态通知。状态随任务传回，不存在跨线程共享的当前对话。
export function advanceProtocol(_ctx: PluginContext, state: State, payload: {
  thread?: { id?: string }; threadId?: string;
  turn?: { id?: string; status?: string; error?: { message?: string } | null };
}): ProtocolStep {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { kind: "failed", message: "Codex 返回的协议数据无效" };
  }
  switch (state.stage) {
    case "initialize": {
      const { cwd, targetModel: model, targetServiceTier: serviceTier } = state.input;
      return {
        kind: "request",
        before: { method: "initialized", params: {} },
        call: { method: "thread/start", params: { cwd, model, serviceTier } },
        state: { stage: "open", input: state.input } satisfies State,
      };
    }
    case "open": {
      const threadId = payload.thread?.id;
      if (!validId(threadId)) return { kind: "failed", message: "Codex 未返回有效的会话 ID" };
      const { text, targetEffort: effort } = state.input;
      return {
        kind: "request",
        call: { method: "turn/start", params: { threadId, input: [{ type: "text", text }], effort } },
        state: { stage: "start", threadId } satisfies State,
      };
    }
    case "start": {
      const { threadId } = state;
      const turnId = payload.turn?.id;
      if (!validId(turnId)) return { kind: "failed", message: "Codex 未返回有效的轮次 ID" };
      return {
        kind: "wait", conversationId: threadId,
        interrupt: { method: "turn/interrupt", params: { threadId, turnId } },
        state: { stage: "running", threadId, turnId } satisfies State,
      };
    }
    case "running": {
      const turn = payload.turn;
      if (payload.threadId !== state.threadId || turn?.id !== state.turnId) return { kind: "ignore" };
      if (turn.status === "completed" && !turn.error) return { kind: "complete" };
      return { kind: "failed", message: turn.status === "interrupted" ? "Codex 已中止本轮对话" :
        turn.error?.message || "Codex 未能完成本轮对话" };
    }
  }
}
