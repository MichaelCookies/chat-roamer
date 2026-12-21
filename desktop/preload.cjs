const { contextBridge, ipcRenderer } = require("electron");

let closeListenerCount = 0;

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
  openExternal: (url) => ipcRenderer.invoke("archive:open-external", url),
  exportPdf: (payload) => ipcRenderer.invoke("archive:export-pdf", payload),
  revealLastExportedPdf: () => ipcRenderer.invoke("archive:reveal-last-pdf"),
  setTitleBarOverlay: (opts) =>
    ipcRenderer.invoke("archive:set-titlebar-overlay", opts),
});
