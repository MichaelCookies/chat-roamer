export interface CloseChoicePayload {
  action: "tray" | "quit" | "cancel";
  remember: boolean;
}

export interface CloseChoiceDeps {
  closeDialog: () => void;
  afterDomUpdate: () => Promise<void>;
  waitCleanPaint: () => Promise<void>;
  resolveClosePrompt?: (payload: CloseChoicePayload) => Promise<unknown> | unknown;
}

export type ActiveTaskConfirmAction = "quit" | "update" | "restart" | "switch-data-dir";

export interface ActiveTaskConfirmRequest {
  requestId: string;
  action: ActiveTaskConfirmAction;
  runningTaskCount: number;
}

export interface ActiveTaskConfirmReply {
  requestId: string;
  proceed: boolean;
}

export interface ActiveTaskConfirmCopy {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
}

export function describeActiveTaskConfirm(
  action: ActiveTaskConfirmAction,
  runningTaskCount: number,
): ActiveTaskConfirmCopy {
  const count = Math.max(1, Math.floor(Number(runningTaskCount) || 0));
  const title = `仍有 ${count} 个任务正在后台执行`;
  switch (action) {
    case "update":
      return {
        title,
        description: "立即重启安装更新会中断正在运行的助手任务，建议等任务完成后再重启。",
        confirmLabel: "中断并重启",
        cancelLabel: "稍后再重启",
      };
    case "restart":
      return {
        title,
        description: "现在重启会直接中断正在运行的助手任务，建议等任务完成后再操作。",
        confirmLabel: "中断并重启",
        cancelLabel: "暂不重启",
      };
    case "switch-data-dir":
      return {
        title,
        description: "切换数据目录需要重启应用，现在继续会直接中断正在运行的助手任务。",
        confirmLabel: "中断并切换",
        cancelLabel: "暂不切换",
      };
    case "quit":
    default:
      return {
        title,
        description: "现在退出会直接中断正在运行的助手任务，未落盘的进度可能丢失。",
        confirmLabel: "中断并退出",
        cancelLabel: "暂不退出",
      };
  }
}

/**
 * 关闭确认框结算序列：最小化到托盘前先关闭弹窗并等待干净帧提交，
 * 避免 Windows 从托盘重新唤醒窗口时闪现关闭弹窗残影。
 */
export async function executeCloseChoice(
  payload: CloseChoicePayload,
  deps: CloseChoiceDeps,
): Promise<void> {
  deps.closeDialog();
  if (payload.action === "tray") {
    await deps.afterDomUpdate();
    await deps.waitCleanPaint();
  }
  await deps.resolveClosePrompt?.(payload);
}
