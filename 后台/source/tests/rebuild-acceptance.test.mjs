import assert from "node:assert/strict";
import test from "node:test";

const lib = "../app/lib/rebuild-acceptance.ts";

test("parses node test pass and fail counts", async () => {
  const { parseNodeTestCounts } = await import(lib);
  const output = "# tests 7\n# pass 7\n# fail 0\n";
  assert.deepEqual(parseNodeTestCounts(output), { pass: 7, fail: 0 });
});

test("never marks acceptance passed when the visual baseline is missing", async () => {
  const { summarizeAcceptance } = await import(lib);
  const summary = summarizeAcceptance({
    checks: [
      { id: "visual:baseline", label: "截图基线", status: "blocked", detail: "缺失" },
    ],
    tests: { command: "node --test x", exitCode: 0, pass: 7, fail: 0, durationMs: 1, stdoutTail: "", stderrTail: "" },
  });
  assert.equal(summary.status, "blocked");
  assert.match(summary.conclusion, /截图基线/);
});

test("visual diff blocks above 3% and passes within it", async () => {
  const { visualDiffStatus } = await import(lib);
  assert.equal(visualDiffStatus(0.058), "blocked");
  assert.equal(visualDiffStatus(0.03), "passed");
});

test("原型基线跨 Chrome/Electron 渲染路径时只记录不判定", async () => {
  const { visualDiffVerdict } = await import(lib);
  const cross = visualDiffVerdict(0.058, "D:/x/03-截图基线/原型-首页.png");
  assert.equal(cross.status, "passed");
  assert.equal(cross.crossRenderer, true);
  assert.match(cross.detail, /跨渲染路径参考偏差 5.8%，只记录不判定/);
  const crossWorse = visualDiffVerdict(0.2, "D:/x/03-截图基线/原型-首页.png");
  assert.equal(crossWorse.status, "passed");
  assert.match(crossWorse.detail, /尚未取得同渲染基线/);
  const same = visualDiffVerdict(0.058, "D:/x/03-截图基线/原应用-首页.png");
  assert.equal(same.status, "blocked");
  assert.match(same.detail, /超过 3% 阈值/);
});

test("跨路径仅参考时验收结论标明未签同渲染基线", async () => {
  const { summarizeAcceptance } = await import(lib);
  const summary = summarizeAcceptance({
    checks: [
      {
        id: "visual:diff",
        label: "截图像素对比",
        status: "passed",
        detail: "跨渲染路径参考偏差 5.8%，只记录不判定；基线为 Chrome 原型、实际为 Electron 程序，尚未取得同渲染基线",
      },
    ],
    tests: { command: "node --test x", exitCode: 0, pass: 7, fail: 0, durationMs: 1, stdoutTail: "", stderrTail: "" },
  });
  assert.equal(summary.status, "passed");
  assert.match(summary.conclusion, /尚未取得同渲染基线签字/);
});

test("failed behavior test wins over a missing baseline", async () => {
  const { summarizeAcceptance } = await import(lib);
  const summary = summarizeAcceptance({
    checks: [
      { id: "tests:result", label: "行为单测结果", status: "failed", detail: "1 失败" },
      { id: "visual:baseline", label: "截图基线", status: "blocked", detail: "缺失" },
    ],
    tests: { command: "node --test x", exitCode: 1, pass: 6, fail: 1, durationMs: 1, stdoutTail: "", stderrTail: "" },
  });
  assert.equal(summary.status, "failed");
});

test("构建失败不能因为单测通过就判通过", async () => {
  const { summarizeAcceptance } = await import(lib);
  const summary = summarizeAcceptance({
    checks: [],
    builds: [
      {
        id: "build:build",
        label: "build 构建",
        command: "npm run build --if-present",
        status: "failed",
        exitCode: 2,
        durationMs: 10,
        stdoutTail: "",
        stderrTail: "type error",
      },
    ],
    tests: { command: "npm run test --if-present", exitCode: 0, pass: 2, fail: 0, durationMs: 1, stdoutTail: "", stderrTail: "" },
  });
  assert.equal(summary.status, "failed");
  assert.match(summary.conclusion, /build 构建/);
});
