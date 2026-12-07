import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("desktop", {
  getAppInfo: () => ipcRenderer.invoke("app:info"),
});
