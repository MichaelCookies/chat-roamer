const { contextBridge, ipcRenderer } = require("electron");

let closeListenerCount = 0;
let activeTaskConfirmListenerCount = 0;

contextBridge.exposeInMainWorld("archiveDesktop", {
  isDesktop: true,
  platform: process.platform,
  pickDirectory: (defaultPath) =>
    ipcRenderer.invoke("archive:pick-directory", defaultPath),
  getDataStorage: () => ipcRenderer.invoke("archive:get-data-storage"),
  openDataDirectory: () => ipcRenderer.invoke("archive:open-data-dir"),
  openDirectoryPath: (targetDir) => ipcRenderer.invoke("archive:open-directory-path", targetDir),
  setDataDirectory: (targetDir) => ipcRenderer.invoke("archive:set-data-dir", targetDir),
  getTraySettings: () => ipcRenderer.invoke("archive:get-tray-settings"),
  setTraySettings: (patch) => ipcRenderer.invoke("archive:set-tray-settings", patch),
  resolveClosePrompt: (payload) => ipcRenderer.invoke("archive:resolve-close-prompt", payload),
  resolveActiveTaskConfirm: (payload) =>
    ipcRenderer.invoke("archive:resolve-active-task-confirm", payload),
  onActiveTaskConfirmRequested: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = (_event, payload) =>
      listener(payload || { requestId: "", action: "quit", runningTaskCount: 1 });
    ipcRenderer.on("archive:active-task-confirm-requested", handler);
    activeTaskConfirmListenerCount += 1;
    if (activeTaskConfirmListenerCount === 1) {
      ipcRenderer.send("archive:active-task-confirm-listener-ready", true);
    }
    return () => {
      ipcRenderer.removeListener("archive:active-task-confirm-requested", handler);
      activeTaskConfirmListenerCount = Math.max(0, activeTaskConfirmListenerCount - 1);
      if (activeTaskConfirmListenerCount === 0) {
        ipcRenderer.send("archive:active-task-confirm-listener-ready", false);
      }
    };
  },
  onCloseRequested: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = (_event, payload) => listener(payload || { runningTaskCount: 0 });
    ipcRenderer.on("archive:close-requested", handler);
    closeListenerCount += 1;
    if (closeListenerCount === 1) {
      ipcRenderer.send("archive:close-listener-ready", true);
    }
    return () => {
      ipcRenderer.removeListener("archive:close-requested", handler);
      closeListenerCount = Math.max(0, closeListenerCount - 1);
      if (closeListenerCount === 0) {
        ipcRenderer.send("archive:close-listener-ready", false);
      }
    };
  },
  restartApp: () => ipcRenderer.invoke("archive:restart-app"),
  notifyWhenUnfocused: (payload) =>
    ipcRenderer.invoke("archive:notify-unfocused", payload),
  openExternal: (url) => ipcRenderer.invoke("archive:open-external", url),
  exportPdf: (payload) => ipcRenderer.invoke("archive:export-pdf", payload),
  revealLastExportedPdf: () => ipcRenderer.invoke("archive:reveal-last-pdf"),
  setTitleBarOverlay: (opts) =>
    ipcRenderer.invoke("archive:set-titlebar-overlay", opts),
  getUpdateState: () => ipcRenderer.invoke("archive:update-get-state"),
  checkForUpdates: () => ipcRenderer.invoke("archive:update-check"),
  downloadUpdate: () => ipcRenderer.invoke("archive:update-download"),
  installUpdateNow: () => ipcRenderer.invoke("archive:update-install"),
  setReceivePrerelease: (enabled) =>
    ipcRenderer.invoke("archive:update-set-prerelease", Boolean(enabled)),
  onUpdateStateChanged: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("archive:update-state", handler);
    return () => {
      ipcRenderer.removeListener("archive:update-state", handler);
    };
  },
});
