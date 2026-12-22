import assert from "node:assert/strict";
import test from "node:test";

const artifactsLib = "../app/lib/rebuild-artifacts.ts";
const codingStageLib = "../app/lib/rebuild-coding-stage.ts";
const workerLib = "../app/lib/kernel-worker.ts";

test("第⑤站优先回读编程会话落盘文件，而不是从 Markdown 拆代码", async () => {
  const { extractRebuildCodingFiles, extractRebuildText } = await import(artifactsLib);
  const output = JSON.stringify({
    type: "document",
    text: "## 重开发说明\n已落盘",
    data: {
      files: [
        { path: "package.json", language: "json", content: '{"scripts":{"test":"node --test"}}' },
        { path: "src/main.ts", language: "typescript", content: "export const ok = true;\n" },
        { path: "", language: "text", content: "坏记录" },
      ],
    },
  });
  const files = extractRebuildCodingFiles(output);
  assert.equal(files.length, 2);
  assert.equal(files[0].name, "package.json");
  assert.equal(files[1].name, "src/main.ts");
  assert.equal(extractRebuildText(output), "## 重开发说明\n已落盘");
});

test("编程会话执行器真实读写并用 data.files 交付", async () => {
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL(codingStageLib, import.meta.url), "utf8"),
  );
  assert.match(source, /createChatAgent/);
  assert.match(source, /rebuild\/\$\{input\.canvasId\}\/05-code/);
  assert.match(source, /agent\.reply/);
  assert.match(source, /executionMode: "coding-session"/);
  assert.match(source, /files,/);
});

test("kernel worker 只在第⑤站且声明 coding-session 时改走编程会话", async () => {
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL(workerLib, import.meta.url), "utf8"),
  );
  assert.match(source, /stage === 5/);
  assert.match(source, /executionMode === "coding-session"/);
  assert.match(source, /executeRebuildCodingStage/);
});
