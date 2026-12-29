import { truncateText } from "../shared/text-utils";
import type { ContextMail } from "../shared/types";
import type { PluginHost } from "./plugin-host";

interface Reply {
  taskId: string;
  source: string;
  conversationId: string;
  text: string;
}

/** 只接受本次独占进程的输出。插件选择解析协议；宿主控制容量、权限和执行归属。 */
export class CliReplies {
  private readonly byAttempt = new Map<string, Reply>();

  get(task: ContextMail): string | undefined {
    if (task.status !== "delivered" || task.executionPhase !== "runner_finished" || !task.settledAttemptId) return;
    const r = this.byAttempt.get(task.settledAttemptId);
    if (r && r.taskId === task.id && r.source === task.targetSource && r.conversationId === task.targetConversationId) return r.text;
  }

  clear(source?: string) {
    if (!source) this.byAttempt.clear();
    else for (const [id, result] of this.byAttempt) if (result.source === source) this.byAttempt.delete(id);
  }

  async capture(task: ContextMail, host: PluginHost, run: (write?: (data: Buffer) => void) => Promise<void>) {
    const { targetSource: source, attemptId } = task;
    if (task.origin !== "mcp" || !attemptId || !host.hasPermission(source, "read_sessions")) return run();
    let valid = true, bytes = 0;
    const chunks: Buffer[] = [];
    const unwatch = host.onChange(id => { if (id === source) valid = false; });
    try {
      await run(data => {
        bytes += data.length;
        if (bytes <= 1024 * 1024) chunks.push(data);
        else { valid = false; chunks.length = 0; }
      });
      if (!valid || !chunks.length || !host.hasPermission(source, "spawn_cli") || !host.hasPermission(source, "read_sessions")) return;
      // 缺少终态、解析失败或输出超过上限，只能确认执行器退出，不能重跑或猜历史答案。
      const result = await host.invoke<{ conversationId: string; text: string } | null>(
        source, "parseCliReply", Buffer.concat(chunks).toString("utf8"),
      ).catch(() => null);
      if (!valid || !result || typeof result.text !== "string" || !result.text.trim() ||
          typeof result.conversationId !== "string" || !result.conversationId ||
          (task.targetConversationId && result.conversationId !== task.targetConversationId)) return;
      // 短期证据只放在内存，不将对话正文写入信箱或通知。重启后宁可报告未确认。
      this.byAttempt.set(attemptId, { taskId: task.id, source, conversationId: result.conversationId, text: truncateText(result.text, 12000) });
      if (this.byAttempt.size > 100) this.byAttempt.delete(this.byAttempt.keys().next().value!);
    } finally { unwatch(); }
  }
}
