"use strict";

const { app, nativeImage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const baseline = process.env.XL_DIFF_BASELINE;
const actual = process.env.XL_DIFF_ACTUAL;
const target = process.env.XL_DIFF_TARGET;
const threshold = Number(process.env.XL_DIFF_PIXEL_THRESHOLD ?? "24");

if (!baseline || !actual || !target) {
  console.error("XL_DIFF_BASELINE / XL_DIFF_ACTUAL / XL_DIFF_TARGET required");
  process.exit(2);
}

app.disableHardwareAcceleration();

app.whenReady().then(() => {
  const base = nativeImage.createFromPath(baseline);
  const shot = nativeImage.createFromPath(actual);
  if (base.isEmpty() || shot.isEmpty()) {
    throw new Error("无法读取截图");
  }
  const width = Math.min(base.getSize().width, shot.getSize().width);
  const height = Math.min(base.getSize().height, shot.getSize().height);
  const crop = { x: 0, y: 0, width, height };
  const left = base.crop(crop).toBitmap();
  const right = shot.crop(crop).toBitmap();
  const pixels = width * height;
  const diff = Buffer.alloc(pixels * 4);
  let changed = 0;
  for (let index = 0; index < pixels; index += 1) {
    const offset = index * 4;
    const delta = Math.max(
      Math.abs(left[offset] - right[offset]),
      Math.abs(left[offset + 1] - right[offset + 1]),
      Math.abs(left[offset + 2] - right[offset + 2]),
    );
    if (delta > threshold) {
      changed += 1;
      diff[offset] = 40;
      diff[offset + 1] = 40;
      diff[offset + 2] = 230;
      diff[offset + 3] = 255;
    } else {
      const gray = Math.round(
        (left[offset] + left[offset + 1] + left[offset + 2]) / 3 / 3 + 200,
      );
      diff[offset] = gray;
      diff[offset + 1] = gray;
      diff[offset + 2] = gray;
      diff[offset + 3] = 255;
    }
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(
    target,
    nativeImage
      .createFromBitmap(diff, { width, height, scaleFactor: 1 })
      .toPNG(),
  );
  console.log(
    JSON.stringify({
      width,
      height,
      changed,
      pixels,
      ratio: pixels ? changed / pixels : 1,
      diffPath: target,
    }),
  );
  app.quit();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
