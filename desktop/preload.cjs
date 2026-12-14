const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("archiveDesktop", {
  isDesktop: true,
  platform: process.platform,
  pickDirectory: (defaultPath) =>
    ipcRenderer.invoke("archive:pick-directory", defaultPath),
  getDataStorage: () => ipcRenderer.invoke("archive:get-data-storage"),
  openDataDirectory: () => ipcRenderer.invoke("archive:open-data-dir"),
  setDataDirectory: (targetDir) => ipcRenderer.invoke("archive:set-data-dir", targetDir),
  restartApp: () => ipcRenderer.invoke("archive:restart-app"),
  setTitleBarOverlay: (opts) =>
    ipcRenderer.invoke("archive:set-titlebar-overlay", opts),
});
