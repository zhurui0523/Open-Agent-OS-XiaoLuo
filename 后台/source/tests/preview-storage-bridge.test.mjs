/**
 * 预览存储桥（父页面侧）：按 scope 持久化沙箱 iframe 回传的 localStorage 写操作。
 *  - 首帧种子 = 父页面快照；写操作类型/scope/键值都校验后才落主应用 localStorage；
 *  - 不同任务/文件的 scope 隔离；错误 scope、非字符串值、超限快照一律拒绝。
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appPath = (p) => fileURLToPath(new URL("app/" + p, new URL("../", import.meta.url)));
const { readPreviewStorage, applyPreviewStorageMessage, PREVIEW_STORAGE_MESSAGE } = await import(
  pathToFileURL(appPath("xiaoluo-brain/lib/brain/preview-storage.ts")).href
);

function makeFakeStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k)),
    clear: () => map.clear(),
    dump: () => map,
  };
}

test("预览存储桥：set/remove/clear 回传到父页面 localStorage 并可按 scope 读回", () => {
  const previousWindow = globalThis.window;
  const fake = makeFakeStorage();
  globalThis.window = { localStorage: fake };
  try {
    const scope = "conv-1:index.html";
    assert.deepEqual(readPreviewStorage(scope), {});
    const msg = (extra) => ({ type: PREVIEW_STORAGE_MESSAGE, scope, ...extra });

    assert.equal(applyPreviewStorageMessage(scope, msg({ op: "set", key: "todos", value: "[1,2]" })), true);
    assert.equal(applyPreviewStorageMessage(scope, msg({ op: "set", key: "theme", value: "dark" })), true);
    assert.deepEqual(readPreviewStorage(scope), { todos: "[1,2]", theme: "dark" });
    assert.deepEqual(readPreviewStorage("conv-2:index.html"), {}, "不同任务 scope 必须隔离");

    assert.equal(applyPreviewStorageMessage(scope, msg({ op: "remove", key: "theme" })), true);
    assert.deepEqual(readPreviewStorage(scope), { todos: "[1,2]" });
    assert.equal(applyPreviewStorageMessage(scope, msg({ op: "clear" })), true);
    assert.deepEqual(readPreviewStorage(scope), {});

    // 错误 scope / type / 非字符串值 / 未知操作：全部拒绝，不污染存储
    assert.equal(applyPreviewStorageMessage(scope, { ...msg({ op: "set", key: "a", value: "1" }), scope: "other" }), false);
    assert.equal(applyPreviewStorageMessage(scope, { ...msg({ op: "set", key: "a", value: "1" }), type: "other" }), false);
    assert.equal(applyPreviewStorageMessage(scope, msg({ op: "set", key: "a", value: 123 })), false);
    assert.equal(applyPreviewStorageMessage(scope, msg({ op: "noop", key: "a" })), false);
    assert.equal(applyPreviewStorageMessage(scope, null), false);
    assert.deepEqual(readPreviewStorage(scope), {});
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("预览存储桥：损坏数据回退空对象，超大快照拒绝写入", () => {
  const previousWindow = globalThis.window;
  const fake = makeFakeStorage();
  globalThis.window = { localStorage: fake };
  try {
    const scope = "conv-3:index.html";
    fake.setItem("xiaoluo.preview.storage.v1:" + scope, "{broken json");
    assert.deepEqual(readPreviewStorage(scope), {}, "损坏的存档不能让预览启动失败");

    const huge = "x".repeat(300 * 1024);
    assert.equal(
      applyPreviewStorageMessage(scope, { type: PREVIEW_STORAGE_MESSAGE, scope, op: "set", key: "big", value: huge }),
      false,
      "超过 256KB 的快照应拒绝落盘",
    );
    assert.deepEqual(readPreviewStorage(scope), {});
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});