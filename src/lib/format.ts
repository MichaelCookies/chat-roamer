import type { Harness, MailTarget } from "../../shared/types";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatLocalDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatDateTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatDateRange(
  startedAt?: string,
  endedAt?: string,
  fallbackUpdatedAt?: string,
): { text: string; isExact: boolean } {
  const start = formatLocalDate(startedAt);
  const end = formatLocalDate(endedAt);
  if (start && end) {
    return {
      text: start === end ? start : `${start} ~ ${end}`,
      isExact: true,
    };
  }
  if (start || end) {
    return { text: start || end, isExact: true };
  }
  const fallback = formatLocalDate(fallbackUpdatedAt);
  return {
    text: fallback ? `文件日期 ${fallback}` : "",
    isExact: false,
  };
}

export function buildPullPromptText(target: MailTarget): string {
  if (target.targetConversationId) {
    return `请调用 chat-roamer MCP 的 roamer_standby（mode="check", source="${target.targetSource}", conversationId="${target.targetConversationId}"）查收当前会话的待处理消息并按要求处理。`;
  }
  return `请调用 chat-roamer MCP 的 roamer_standby（mode="check", source="${target.targetSource}", cwd="${target.targetCwd ?? ""}"）查收当前工作区的待处理消息并按要求处理。`;
}

export function buildStandbyLaunchPromptText(target: MailTarget): string {
  const idPart = target.targetConversationId
    ? `, conversationId="${target.targetConversationId}"`
    : target.targetCwd
      ? `, cwd="${target.targetCwd}"`
      : "";
  return `开启会话漫游机自动协作待命：若当前上下文尚未自动注入待命配置，请先调用 chat-roamer 的 roamer_standby（mode="check", source="${target.targetSource}"${idPart}）读取配置并立即进入等待循环。`;
}

export function buildStandbyProtocolMailContent(opts: {
  selfSource: Harness;
  selfSourceLabel?: string;
  selfId: string;
  selfTitle: string;
  maxHops: number;
  idleMinutes: number;
  chainId: string;
  partner?: { source: Harness; sourceLabel?: string; id: string; title: string };
}): string {
  const pollMaxCount = Math.max(1, Math.ceil((opts.idleMinutes * 60) / 50));
  const selfLabel = opts.selfSourceLabel || opts.selfSource;
  const lines = [
    "【会话漫游机 / 自动协作待命协议】已通过会话漫游机注入本配置，无需重复调用 check，请立即从第 1 步开始执行。",
    `当前待命会话：${selfLabel}《${opts.selfTitle}》（source="${opts.selfSource}", conversationId="${opts.selfId}"）`,
  ];
  if (opts.partner) {
    const partnerLabel = opts.partner.sourceLabel || opts.partner.source;
    lines.push(
      `已绑定结对伙伴（主控方）：${partnerLabel}《${opts.partner.title}》（source="${opts.partner.source}", conversationId="${opts.partner.id}"）`,
    );
  }
  lines.push(
    `协作边界：共用 chainId="${opts.chainId}"，maxHops=${opts.maxHops}，单次等信 timeoutSec=50，连续空等待 ${pollMaxCount} 次（约 ${opts.idleMinutes} 分钟）自动结束。`,
    "",
    "请严格按以下步骤持续循环：",
    `1. 立即调用 chat-roamer MCP 的 roamer_standby（mode="wait", source="${opts.selfSource}", conversationId="${opts.selfId}", timeoutSec=50）原地等待来信。`,
    `2. 边界判断：若返回 stopped=true，立刻退出循环并简要告知用户已结束待命；若返回 timedOut=true 且 item 为 null，在连续空超时未达到 ${pollMaxCount} 次前继续调用 roamer_standby(mode="wait")，达到上限则自动收工停下（一旦收到有效消息，连续超时计数归零）。`,
  );
  if (opts.partner) {
    lines.push(
      `3. 收到任务后在当前工作区授权范围内执行。若消息明确包含 [协作结束]，完成收尾后退出循环；否则调用 roamer_ask（source="${opts.partner.source}", conversationId="${opts.partner.id}", chainId="${opts.chainId}", maxHops=${opts.maxHops}, waitSec=0, prompt="..."）将执行结果与变更摘要发回主控伙伴，随后立即回到第 1 步继续调用 roamer_standby。`,
    );
  } else {
    lines.push(
      `3. 收到任务后在当前工作区授权范围内执行。若消息明确包含 [协作结束]，完成收尾后退出循环；否则若来信指明了回信 source 与 conversationId，调用 roamer_ask（chainId="${opts.chainId}", maxHops=${opts.maxHops}, waitSec=0）回传简明结果摘要，随后立即回到第 1 步继续调用 roamer_standby。`,
    );
  }
  return lines.join("\n");
}

export function buildMasterPairingMailContent(opts: {
  masterSource: Harness;
  masterSourceLabel?: string;
  masterId: string;
  masterTitle: string;
  standbySource: Harness;
  standbySourceLabel?: string;
  standbyId: string;
  standbyTitle: string;
  chainId: string;
  maxHops: number;
  idleMinutes: number;
  autoWakeTarget?: boolean;
  initialTask?: string;
}): string {
  const pollMaxCount = Math.max(1, Math.ceil((opts.idleMinutes * 60) / 50));
  const masterLabel = opts.masterSourceLabel || opts.masterSource;
  const standbyLabel = opts.standbySourceLabel || opts.standbySource;
  const trimmedTask = opts.initialTask?.trim() ?? "";
  const dispatchStep = opts.autoWakeTarget
    ? `1. 派活：需要伙伴执行或协查时，直接调用 roamer_ask（source="${opts.standbySource}", conversationId="${opts.standbyId}", chainId="${opts.chainId}", maxHops=${opts.maxHops}, prompt="..."）。若伙伴在 50 秒内完成会直接返回 reply；若仍在长耗时运行可按返回的 nextCall 调用 roamer_task 继续等待。`
    : `1. 派活：需要伙伴执行或协查时，调用 roamer_ask（source="${opts.standbySource}", conversationId="${opts.standbyId}", chainId="${opts.chainId}", maxHops=${opts.maxHops}, waitSec=0, prompt="..."）将任务发给待命伙伴。`;
  const lines = [
    trimmedTask
      ? "【会话漫游机 / 双端结对协作配置】当前会话担任主控派活方，请按下方首轮任务与伙伴信息立即推进协作："
      : "【会话漫游机 / 双端结对协作配置】当前会话担任主控派活方，请结合用户接下来的真实任务使用下列伙伴信息：",
    `当前主控会话：${masterLabel}《${opts.masterTitle}》（source="${opts.masterSource}", conversationId="${opts.masterId}"）`,
    `待命伙伴会话：${standbyLabel}《${opts.standbyTitle}》（source="${opts.standbySource}", conversationId="${opts.standbyId}"）`,
    `共用参数：chainId="${opts.chainId}"，maxHops=${opts.maxHops}。`,
    "",
    "协作约定：",
    dispatchStep,
    `2. 接回传：若伙伴采用窗口待命回传模式，调用 roamer_standby（mode="wait", source="${opts.masterSource}", conversationId="${opts.masterId}", timeoutSec=50）接收伙伴回传（可在 ${pollMaxCount} 次内轮询；若返回 stopped=true 则立即停止等待）。`,
    `3. 收尾：全部任务验收通过或需要终止协作时，可在最后一条发往伙伴的消息里附上 [协作结束] 或直接向用户汇报结果。`,
  ];
  if (trimmedTask) {
    lines.push("", "首轮任务指令：", trimmedTask);
  }
  return lines.join("\n");
}
