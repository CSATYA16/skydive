/* eslint-disable @typescript-eslint/no-require-imports */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("skydiveUpdater", {
  check: () => ipcRenderer.invoke("updater:check"),
  downloadAndInstall: (downloadUrl) =>
    ipcRenderer.invoke("updater:download-and-install", downloadUrl),
  onUpdateAvailable: (callback) => {
    const listener = (_event, info) => callback(info);
    ipcRenderer.on("updater:available", listener);
    return () => ipcRenderer.removeListener("updater:available", listener);
  },
  onProgress: (callback) => {
    const listener = (_event, pct) => callback(pct);
    ipcRenderer.on("updater:progress", listener);
    return () => ipcRenderer.removeListener("updater:progress", listener);
  },
});

contextBridge.exposeInMainWorld("skydiveBridge", {
  getStatus: () => ipcRenderer.invoke("bridge:status"),
});
