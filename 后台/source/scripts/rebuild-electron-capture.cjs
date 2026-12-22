"use strict";

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const codeDir = process.env.XL_CODE_DIR;
const target = process.env.XL_SHOT_TARGET;
if (!codeDir || !target) {
  console.error("XL_CODE_DIR / XL_SHOT_TARGET required");
  process.exit(2);
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1360,
    height: 900,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(codeDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  await win.loadFile(path.join(codeDir, "index.html"));
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const image = await win.webContents.capturePage();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, image.toPNG());
  console.log(`captured ${target} ${fs.statSync(target).size}`);
  app.quit();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
