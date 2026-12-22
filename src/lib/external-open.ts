export {
  buildExternalCreateUrl,
  formatExternalPromptWithRefs,
  resolveExternalOpenAction,
  type ResolvedExternalOpenAction,
} from "../../shared/external-open";

/**
 * 通过桌面端受控 IPC（浏览器预览模式回退临时锚点）拉起外部原生应用。
 */
export async function launchExternalUri(
  url: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!url.trim()) return { ok: false, error: "外部链接为空" };
  if (typeof window !== "undefined" && window.archiveDesktop?.openExternal) {
    return window.archiveDesktop.openExternal(url);
  }
  if (typeof document !== "undefined") {
    const a = document.createElement("a");
    a.href = url;
    if (/^https?:\/\//i.test(url)) {
      a.target = "_blank";
    }
    a.rel = "noopener noreferrer";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return { ok: true };
  }
  return { ok: false, error: "当前环境不支持拉起外部应用" };
}
