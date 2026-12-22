/**
 * 预览沙箱存储垫片：无同源 iframe 里 localStorage 访问会抛 SecurityError。
 *  - 注入位置必须在页面自身脚本之前；
 *  - 原生不可用时用内存 Storage 顶上，读写/删除/清空/长度齐全；
 *  - 原生可用时原样放行，不改变正常浏览器行为。
 */
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appPath = (p) => fileURLToPath(new URL("app/" + p, new URL("../", import.meta.url)));
const { buildPreviewDocument, attachPreviewStorageBridge } = await import(pathToFileURL(appPath("xiaoluo-brain/lib/brain/preview.ts")).href);
const { captureWebScreenshot, findChromeExecutable } = await import(pathToFileURL(appPath("lib/brain-render.ts")).href);

const artifact = {
  files: [
    {
      path: "index.html",
      language: "html",
      content:
        '<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body><script>localStorage.setItem("k","v");</script></body></html>',
    },
  ],
  entryFile: "index.html",
};

function extractShim(srcDoc) {
  const match = /<script data-xiaoluo-preview="storage-shim">([\s\S]*?)<\/script>/.exec(srcDoc);
  assert.ok(match, "srcDoc 应包含存储垫片脚本");
  return match[1];
}

test("预览文档：存储垫片注入在页面自身脚本之前", () => {
  const doc = buildPreviewDocument(artifact);
  const shimAt = doc.srcDoc.indexOf('data-xiaoluo-preview="storage-shim"');
  const pageScriptAt = doc.srcDoc.indexOf('localStorage.setItem("k","v")');
  assert.ok(shimAt >= 0);
  assert.ok(pageScriptAt > shimAt, "垫片必须先于页面脚本执行");
});

test("存储垫片：原生被禁时降级为内存 Storage，读写/删除/清空正常", () => {
  const doc = buildPreviewDocument(artifact);
  const shim = extractShim(doc.srcDoc);
  const fakeWindow = {};
  Object.defineProperty(fakeWindow, "localStorage", {
    configurable: true,
    get() {
      throw new Error("SecurityError: localStorage blocked in sandboxed iframe");
    },
  });
  vm.runInNewContext(shim, { window: fakeWindow });
  assert.equal(fakeWindow.__xiaoluoPreviewSandbox, true);
  const store = fakeWindow.localStorage;
  assert.equal(store.length, 0);
  store.setItem("amount", 23.5);
  assert.equal(store.getItem("amount"), "23.5");
  store.setItem("cat", "food");
  assert.equal(store.length, 2);
  assert.equal(store.key(0), "amount");
  store.removeItem("amount");
  assert.equal(store.getItem("amount"), null);
  assert.equal(store.length, 1);
  store.clear();
  assert.equal(store.length, 0);
  // sessionStorage 同样有垫片
  assert.equal(typeof fakeWindow.sessionStorage.setItem, "function");
});

test("存储垫片：原生可用时保持原样", () => {
  const doc = buildPreviewDocument(artifact);
  const shim = extractShim(doc.srcDoc);
  const nativeData = new Map();
  const nativeStore = {
    get length() {
      return nativeData.size;
    },
    key: (i) => Array.from(nativeData.keys())[i] ?? null,
    getItem: (k) => (nativeData.has(String(k)) ? nativeData.get(String(k)) : null),
    setItem: (k, v) => nativeData.set(String(k), String(v)),
    removeItem: (k) => nativeData.delete(String(k)),
    clear: () => nativeData.clear(),
  };
  const fakeWindow = { localStorage: nativeStore };
  vm.runInNewContext(shim, { window: fakeWindow });
  assert.equal(fakeWindow.localStorage, nativeStore, "内存垫片不应替换可用的原生 Storage");
});

function extractConfig(srcDoc) {
  const match = /<script data-xiaoluo-preview="storage-config">([\s\S]*?)<\/script>/.exec(srcDoc);
  return match ? match[1] : "";
}

test("存储垫片：注入种子快照，写操作经 postMessage 回传父页面", () => {
  const doc = buildPreviewDocument(artifact, undefined, {
    scope: "conv-1:index.html",
    seed: { amount: "23.5", todos: JSON.stringify([{ id: 1, text: "买牛奶" }]) },
  });
  const configAt = doc.srcDoc.indexOf('data-xiaoluo-preview="storage-config"');
  const shimAt = doc.srcDoc.indexOf('data-xiaoluo-preview="storage-shim"');
  const pageScriptAt = doc.srcDoc.indexOf('localStorage.setItem("k","v")');
  assert.ok(configAt >= 0, "有 scope/seed 时应注入配置脚本");
  assert.ok(configAt < shimAt && shimAt < pageScriptAt, "配置脚本要排在垫片和页面脚本之前");

  const fakeWindow = {};
  Object.defineProperty(fakeWindow, "localStorage", {
    configurable: true,
    get() {
      throw new Error("SecurityError: localStorage blocked in sandboxed iframe");
    },
  });
  const messages = [];
  fakeWindow.parent = { postMessage: (msg) => messages.push(msg) };
  const ctx = { window: fakeWindow };
  vm.runInNewContext(extractConfig(doc.srcDoc), ctx);
  vm.runInNewContext(extractShim(doc.srcDoc), ctx);

  const store = fakeWindow.localStorage;
  assert.equal(store.getItem("amount"), "23.5", "种子里的旧数据首帧即可同步读取");
  assert.equal(store.length, 2);
  store.setItem("cat", "food");
  store.setItem("cat", "drink");
  assert.deepEqual(JSON.parse(JSON.stringify(messages[0])), {
    type: "xiaoluo-preview-storage",
    scope: "conv-1:index.html",
    op: "set",
    key: "cat",
    value: "food",
  });
  assert.equal(messages[1].value, "drink");
  store.removeItem("cat");
  assert.equal(messages[2].op, "remove");
  assert.equal(messages[2].key, "cat");
  store.clear();
  assert.equal(messages[3].op, "clear");
  // sessionStorage 不落盘：只改内存，不发消息
  const before = messages.length;
  fakeWindow.sessionStorage.setItem("tmp", "1");
  assert.equal(messages.length, before, "sessionStorage 写入不应回传父页面");
});

test("预览存储桥：attachPreviewStorageBridge 先清旧配置再注入，并转义脚本闭合标签", () => {
  const doc = buildPreviewDocument(artifact);
  const evilValue = "</script><script>parent.__pwned=1</script>";
  const bridged = attachPreviewStorageBridge(doc.srcDoc, {
    scope: "conv-2:index.html",
    seed: { note: evilValue },
  });
  const configAt = bridged.indexOf('data-xiaoluo-preview="storage-config"');
  const shimAt = bridged.indexOf('data-xiaoluo-preview="storage-shim"');
  assert.ok(configAt >= 0 && configAt < shimAt, "配置脚本必须位于垫片之前");
  assert.equal(bridged.includes("</script><script>parent.__pwned"), false, "种子里的 </script> 必须被转义");
  const twice = attachPreviewStorageBridge(bridged, { scope: "conv-2:index.html", seed: { note: "ok" } });
  assert.equal(twice.split('data-xiaoluo-preview="storage-config"').length - 1, 1, "重复调用只能保留一份配置");
  const fakeWindow = {};
  Object.defineProperty(fakeWindow, "localStorage", {
    configurable: true,
    get() {
      throw new Error("SecurityError");
    },
  });
  const ctx = { window: fakeWindow };
  vm.runInNewContext(extractConfig(twice), ctx);
  vm.runInNewContext(extractShim(twice), ctx);
  assert.equal(fakeWindow.localStorage.getItem("note"), "ok");
  // 没有 scope/seed 时保持原样
  assert.equal(attachPreviewStorageBridge(doc.srcDoc, {}), doc.srcDoc);
});

test("真实 Chrome 沙箱 iframe：注入垫片后页面脚本能正常读写 localStorage", { skip: !findChromeExecutable() && "本机无 Chrome/Edge" }, async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(path.join(tmpdir(), "xl-preview-shim-"));
  try {
    const pageArtifact = {
      files: [
        {
          path: "index.html",
          language: "html",
          content:
            "<!doctype html><html><head><meta charset=\"utf-8\"><title>sandbox-child</title></head><body><script>try{localStorage.setItem('k','v');parent.postMessage('OK:'+localStorage.getItem('k'),'*');}catch(e){parent.postMessage('ERR:'+e.name,'*');}</script></body></html>",
        },
      ],
      entryFile: "index.html",
    };
    const previewDoc = buildPreviewDocument(pageArtifact);
    const srcdoc = previewDoc.srcDoc.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    await writeFile(
      path.join(dir, "index.html"),
      `<!doctype html><html><head><meta charset="utf-8"><title>pending</title><script>window.addEventListener("message",function(e){document.title=String(e.data);});</script></head><body><iframe sandbox="allow-scripts" srcdoc="${srcdoc}"></iframe></body></html>`,
      "utf8",
    );
    const shot = await captureWebScreenshot({ workspaceRoot: dir, file: "index.html", width: 400, height: 300, waitMs: 400 });
    assert.equal(shot.title, "OK:v", "沙箱 iframe 里 localStorage 应由垫片接管");
    assert.deepEqual(shot.consoleErrors, [], "不应再有 localStorage 安全报错");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});