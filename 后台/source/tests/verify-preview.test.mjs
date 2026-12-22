/**
 * verify_preview：无头 Chrome 执行点击/输入/文本断言，作为「功能可用：…」验收的实测证据。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appPath = (p) => fileURLToPath(new URL("app/" + p, new URL("../", import.meta.url)));
const { verifyWebPage, findChromeExecutable } = await import(pathToFileURL(appPath("lib/brain-render.ts")).href);
const { buildChatToolSchemas } = await import(pathToFileURL(appPath("xiaoluo-brain/lib/brain/chat-tools.ts")).href);

test("verify_preview 工具注册：宿主实现 RenderPort.verifyPreview 才出现在工具面", () => {
  const on = buildChatToolSchemas({ fsEnabled: false, commandEnabled: false, renderEnabled: true, renderVerifyEnabled: true }).map(
    (item) => item.function?.name,
  );
  assert.ok(on.includes("verify_preview"), on.join(","));
  assert.ok(on.includes("render_screenshot"));
  const off = buildChatToolSchemas({ fsEnabled: false, commandEnabled: false, renderEnabled: true }).map((item) => item.function?.name);
  assert.equal(off.includes("verify_preview"), false);
});

test("verify_preview：真实无头 Chrome 跑交互步骤并通过断言", { skip: !findChromeExecutable() && "本机无 Chrome/Edge" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "xiaoluo-verify-"));
  try {
    await writeFile(
      join(dir, "index.html"),
      `<!doctype html><html><head><meta charset="utf-8"><title>验证样例</title></head><body>
        <input id="name" placeholder="输入名字">
        <button id="go" type="button">打招呼</button>
        <p id="result" hidden></p>
        <script>
          document.getElementById('go').addEventListener('click', function () {
            var n = document.getElementById('name').value.trim();
            var p = document.getElementById('result');
            p.hidden = false;
            p.textContent = '你好，' + n;
          });
        </script>
      </body></html>`,
    );
    const result = await verifyWebPage({
      workspaceRoot: dir,
      file: "index.html",
      waitMs: 150,
      steps: [
        { action: "fill", selector: "#name", value: "小逻", label: "输入名字" },
        { action: "click", text: "打招呼", label: "点击按钮" },
        { action: "assertVisible", selector: "#result" },
        { action: "assertText", expected: "你好，小逻", label: "结果文案" },
        { action: "assertNotText", expected: "未点击" },
      ],
    });
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.equal(result.passedCount, 5);
    assert.deepEqual(result.consoleErrors, []);
    assert.equal(result.title, "验证样例");
    assert.ok(result.steps.every((step) => step.ok));

    const failed = await verifyWebPage({
      workspaceRoot: dir,
      file: "index.html",
      waitMs: 100,
      steps: [
        { action: "click", text: "打招呼" },
        { action: "assertText", expected: "不存在的文案", timeoutMs: 120, label: "故意失败" },
      ],
    });
    assert.equal(failed.passed, false);
    assert.equal(failed.passedCount, 1);
    assert.equal(failed.steps[1].ok, false);
    assert.match(failed.steps[1].detail, /失败/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});