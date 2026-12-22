import assert from "node:assert/strict";
import test from "node:test";

import { runningHubImageSize } from "../app/lib/kernel-executors.ts";

// RunningHub 标准图片接口（ghart-image-g-2.x / sunburst）的 size 硬约束：
// 宽高都是 16 的倍数、单边 ≤ 3840、总像素 655360～8294400、宽高比 1:3～3:1
const MIN_AREA = 655_360;
const MAX_AREA = 8_294_400;

function parse(size) {
  const match = /^(\d+)x(\d+)$/.exec(size);
  assert.ok(match, `size 必须形如 宽x高，实际 ${size}`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

test("runningHubImageSize maps common ratios to explicit pixel sizes", () => {
  assert.equal(runningHubImageSize("16:9", "2k"), "2048x1152");
  assert.equal(runningHubImageSize("1:1", "2k"), "2048x2048");
  assert.equal(runningHubImageSize("3:4", "2k"), "1536x2048");
  assert.equal(runningHubImageSize("16:9", "1k"), "1280x720");
  // 4K 方图超出 8294400 像素预算，要收回到 2880x2880
  assert.equal(runningHubImageSize("1:1", "4k"), "2880x2880");
});

test("runningHubImageSize keeps every offered ratio inside the API limits", () => {
  const ratios = [
    "1:1",
    "1:2",
    "2:1",
    "1:3",
    "3:1",
    "2:3",
    "3:2",
    "3:4",
    "4:3",
    "4:5",
    "5:4",
    "9:16",
    "21:9",
    "9:21",
    "16:9",
  ];
  for (const resolution of ["1k", "2k", "4k"]) {
    for (const ratio of ratios) {
      const size = runningHubImageSize(ratio, resolution);
      const { width, height } = parse(size);
      const area = width * height;
      assert.equal(width % 16, 0, `${ratio}@${resolution} 宽不是 16 的倍数：${size}`);
      assert.equal(
        height % 16,
        0,
        `${ratio}@${resolution} 高不是 16 的倍数：${size}`,
      );
      assert.ok(width <= 3840 && height <= 3840, `${size} 单边超 3840`);
      assert.ok(area >= MIN_AREA, `${size} 总像素低于下限`);
      assert.ok(area <= MAX_AREA, `${size} 总像素超出上限`);
      const [rw, rh] = ratio.split(":").map(Number);
      const expected = rw / rh;
      const actual = width / height;
      const drift = Math.abs(actual - expected) / expected;
      assert.ok(
        drift < 0.05,
        `${ratio}@${resolution} 比例漂移 ${(drift * 100).toFixed(1)}%：${size}`,
      );
    }
  }
});

test("runningHubImageSize falls back to square when the ratio is unusable", () => {
  assert.equal(runningHubImageSize("", "2k"), "2048x2048");
  assert.equal(runningHubImageSize("auto", "2k"), "2048x2048");
  assert.equal(runningHubImageSize("0:0", "2k"), "2048x2048");
});
