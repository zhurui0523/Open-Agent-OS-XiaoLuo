import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const lib = "../app/lib/rebuild-artifact-staging.ts";

test("暂存真实文件：落到 staging、记录大小与 SHA-256", async () => {
  const { stageRebuildArtifacts } = await import(lib);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "xiaoluo-stage-"));
  try {
    const sourceDir = path.join(root, "source");
    await fs.mkdir(sourceDir, { recursive: true });
    const source = path.join(sourceDir, "hello.txt");
    await fs.writeFile(source, "hello");
    const bundle = await stageRebuildArtifacts({
      workspaceRoot: root,
      canvasId: "canvas-test",
      runId: "run-test",
      inputs: [
        {
          nodeId: "edit",
          output: { data: { files: [{ path: source, name: "hello.txt" }] } },
        },
      ],
    });
    assert.equal(bundle.status, "ready");
    assert.equal(bundle.items.length, 1);
    assert.equal(bundle.items[0].bytes, 5);
    assert.equal(
      bundle.items[0].sha256,
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
    assert.ok(
      (await fs.readFile(bundle.items[0].stagedPath, "utf8")) === "hello",
    );
    assert.match(bundle.items[0].stagedPath, /staging[\\/]run-test/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("没有真实产物时不生成空文件冒充", async () => {
  const { stageRebuildArtifacts } = await import(lib);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "xiaoluo-stage-"));
  try {
    const bundle = await stageRebuildArtifacts({
      workspaceRoot: root,
      canvasId: "canvas-test",
      runId: "run-empty",
      inputs: [{ nodeId: "edit", output: { text: "已生成快照" } }],
    });
    assert.equal(bundle.status, "needs_input");
    assert.equal(bundle.items.length, 0);
    assert.match(bundle.reason, /不能生成空文件/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("工作区外文件拒绝暂存", async () => {
  const { stageRebuildArtifacts } = await import(lib);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "xiaoluo-stage-"));
  const outside = path.join(os.tmpdir(), `xiaoluo-outside-${Date.now()}.txt`);
  try {
    await fs.writeFile(outside, "secret");
    const bundle = await stageRebuildArtifacts({
      workspaceRoot: root,
      canvasId: "canvas-test",
      runId: "run-outside",
      inputs: [
        {
          nodeId: "edit",
          output: { data: { artifacts: [{ path: outside, name: "x.txt" }] } },
        },
      ],
    });
    assert.equal(bundle.status, "blocked");
    assert.equal(bundle.items.length, 0);
    assert.match(bundle.blockers.join(""), /工作区外/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { force: true });
  }
});
