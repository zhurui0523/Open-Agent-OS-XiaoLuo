/**
 * render_screenshot：对话代码产物直接截图（服务端端口层）
 *  - write_code 产物不在工作区文件系统里；file 指向产物时服务端临时落盘 → 静态服务 → 截图 → 清理临时目录；
 *  - 工作区已有同名文件时仍以工作区文件为准。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TMP = mkdtempSync(path.join(tmpdir(), "xl-render-artifact-"));
process.env.XIAOLUO_WORKSPACE_ROOT = TMP;

const appPath = (p) => fileURLToPath(new URL("app/" + p, new URL("../", import.meta.url)));
const { createServerPorts } = await import(pathToFileURL(appPath("xiaoluo-brain/lib/brain/server-ports.ts")).href);
const { findChromeExecutable } = await import(pathToFileURL(appPath("lib/brain-render.ts")).href);
const { brainWorkspaceRoot } = await import(pathToFileURL(appPath("lib/brain-sandbox.ts")).href);

function makePorts(userId) {
  return createServerPorts({
    userId,
    conversationId: "conv-render-artifact",
    canvasId: "canvas-1",
    modelId: "model-1",
    emitUi: () => {},
    requestApproval: async () => true,
    requestHostTool: async () => {
      throw new Error("host tool unavailable in test");
    },
  });
}

test("真实链路：file 指向对话代码产物（工作区不存在）时自动临时落盘、截图并清理", { skip: !findChromeExecutable() && "本机无 Chrome/Edge" }, async () => {
  const userId = "preview-artifact-user";
  const ports = makePorts(userId);
  assert.ok(ports.render, "应注册 render 端口");
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><title>产物截图</title></head><body><h1 style="font-size:40px">对话产物直接截图</h1></body></html>';
  const res = await ports.render.screenshot({
    file: "index.html",
    width: 420,
    height: 320,
    waitMs: 120,
    label: "artifact-direct",
    codeFiles: [{ path: "index.html", content: html }],
    entryFile: "index.html",
  });
  assert.equal(res.width, 420);
  assert.equal(res.height, 320);
  assert.equal(res.title, "产物截图");
  assert.match(res.path, /^renders\/artifact-direct-\d{14}\.jpg$/);
  assert.deepEqual(res.consoleErrors, []);
  assert.ok(res.dataUrl.startsWith("data:image/jpeg;base64,"), "应回传可附图的 dataURL");

  const root = brainWorkspaceRoot(userId);
  assert.ok(existsSync(path.join(root, res.path)), "截图应落在工作区 renders/ 下");
  const previewRoot = path.join(root, ".xiaoluo-preview");
  const leftovers = existsSync(previewRoot) ? readdirSync(previewRoot) : [];
  assert.deepEqual(leftovers, [], "临时落盘目录应在截图后清理");
});

test("真实链路：工作区已有同名文件时优先用工作区文件，产物内容不覆盖它", { skip: !findChromeExecutable() && "本机无 Chrome/Edge" }, async () => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const userId = "preview-workspace-user";
  const root = brainWorkspaceRoot(userId);
  await mkdir(path.join(root, "shop"), { recursive: true });
  await writeFile(path.join(root, "shop", "index.html"), '<!doctype html><html><head><title>工作区版本</title></head><body>workspace</body></html>', "utf8");
  const ports = makePorts(userId);
  const res = await ports.render.screenshot({
    file: "shop/index.html",
    width: 360,
    height: 240,
    waitMs: 80,
    label: "workspace-wins",
    codeFiles: [{ path: "index.html", content: '<!doctype html><html><head><title>产物版本</title></head><body>artifact</body></html>' }],
    entryFile: "index.html",
  });
  assert.equal(res.title, "工作区版本", "工作区已有文件时不能被产物临时文件顶替");
});