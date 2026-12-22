import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const asarMod = await import(pathToFileURL(
  "D:/projects/xiaoluo ai agent OS/客户端/source/node_modules/.pnpm/@electron+asar@3.4.1/node_modules/@electron/asar/lib/asar.js",
).href);
const { createPackageWithOptions } = asarMod.default ?? asarMod;

const SRC = "D:\\projects\\xiaoluo ai agent OS\\客户端\\source\\desktop";
const OUT_DIR = path.join(os.tmpdir(), "xiao-luo-client-pack");
const OUT_ASAR = path.join(OUT_DIR, "app.asar");
const STAGE = path.join(OUT_DIR, "stage");

await fsp.rm(OUT_DIR, { recursive: true, force: true });
await fsp.mkdir(STAGE, { recursive: true });

const copyTree = async (from, to) => {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.cp(from, to, { recursive: true });
};

// files: [ "main.mjs", "*.mjs", "*.json", "preload.cjs", "loading.html", "assets/**/*", "local-ai/**/*", "config.production.json", "package.json" ]
const entries = await fsp.readdir(SRC, { withFileTypes: true });
for (const ent of entries) {
  const name = ent.name;
  if (ent.isDirectory()) {
    if (name === "assets" || name === "local-ai") await copyTree(path.join(SRC, name), path.join(STAGE, name));
    continue;
  }
  if (/\.(mjs|json)$/i.test(name) || name === "preload.cjs" || name === "loading.html" || name === "config.production.json") {
    await copyTree(path.join(SRC, name), path.join(STAGE, name));
  }
}

console.log("staged:", (await fsp.readdir(STAGE)).sort().join(", "));

await createPackageWithOptions(STAGE, OUT_ASAR, {
  unpack: "**/*.{mjs,json,cjs,node}",
  unpackDir: "local-ai",
});

const unpackedMain = path.join(OUT_DIR, "app.asar.unpacked", "main.mjs");
const mainText = await fsp.readFile(unpackedMain, "utf8");
console.log("asar 大小:", fs.statSync(OUT_ASAR).size);
console.log("unpacked/main.mjs 含自绘标题栏:", mainText.includes('titleBarOverlay') && mainText.includes('--xl-tb: 56px'));
console.log("unpacked 文件:", (await fsp.readdir(path.join(OUT_DIR, "app.asar.unpacked"))).sort().join(", "));

const DEST = "D:\\Program Files\\AI\\XiaoLuoAgentOS\\resources";
const stamp = Date.now();
await fsp.copyFile(path.join(DEST, "app.asar"), path.join(DEST, `app.asar.bak-repack-${stamp}`));
await fsp.rm(path.join(DEST, "app.asar.unpacked"), { recursive: true, force: true });
await fsp.cp(path.join(OUT_DIR, "app.asar.unpacked"), path.join(DEST, "app.asar.unpacked"), { recursive: true });
await fsp.copyFile(OUT_ASAR, path.join(DEST, "app.asar"));
console.log("已替换安装目录 app.asar + app.asar.unpacked，备份 app.asar.bak-repack-" + stamp);
