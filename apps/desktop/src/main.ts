import path from "node:path";

import { app, BrowserWindow, ipcMain } from "electron";
import started from "electron-squirrel-startup";

const createWindow = async () => {
  const mainWindow = new BrowserWindow({
    height: 600,
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
    },
    width: 800,
  });

  const loadRenderer = MAIN_WINDOW_VITE_DEV_SERVER_URL
    ? () => mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL)
    : () =>
        mainWindow.loadFile(
          path.join(
            import.meta.dirname,
            `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`
          )
        );

  await loadRenderer();

  return mainWindow;
};

const handleActivate = async () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    await createWindow();
  }
};

const main = async () => {
  await app.whenReady();

  ipcMain.handle("app:info", () => ({
    arch: process.arch,
    electron: process.versions.electron,
    name: app.name,
    platform: process.platform,
    version: app.getVersion(),
  }));

  app.on("activate", handleActivate);

  const window = await createWindow();

  window.webContents.openDevTools();
};

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

if (started) {
  app.quit();
} else {
  void main();
}
