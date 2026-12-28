const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("skydiveOverlay", {
  onEvent(handler) {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on("overlay-event", listener);
    return () => ipcRenderer.removeListener("overlay-event", listener);
  },
});
