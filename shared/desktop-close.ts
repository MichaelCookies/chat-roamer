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
