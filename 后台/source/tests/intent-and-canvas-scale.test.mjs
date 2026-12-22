import test from "node:test";
import assert from "node:assert/strict";
import {
  detectIntentGaps,
  normalizeIntentPlan,
} from "../app/lib/intent-analysis.ts";
import { CanvasSpatialIndex } from "../app/lib/canvas-spatial-index.ts";
import { formatRevisionContextBlock } from "../app/lib/server-intent-planner.ts";

test("续聊修改会把上一版计划目标/交付物/任务/验收带入规划提示词", () => {
  const block = formatRevisionContextBlock({
    previousGoal: "制作 60 秒横版品牌宣传视频",
    previousDeliverables: ["60 秒 16:9 成片"],
    previousConstraints: ["横版 16:9", "时长 60 秒"],
    previousTasks: [{ title: "创意简报", kind: "text" }, { title: "视频合成", kind: "video" }],
    previousAcceptance: ["时长在 58–62 秒之间"],
  });
  assert.match(block, /上一版目标：制作 60 秒横版品牌宣传视频/);
  assert.match(block, /上一版交付物：60 秒 16:9 成片/);
  assert.match(block, /上一版任务：创意简报；视频合成/);
  assert.match(block, /上一版验收：时长在 58–62 秒之间/);
  assert.match(block, /修改上一版/);
  assert.equal(formatRevisionContextBlock(null), "");
});

test("Intent planner detects gaps and validates a real branching DAG", () => {
  const gaps = detectIntentGaps("帮我做一个宣传内容");
  assert.ok(gaps.some((gap) => gap.required));

  const plan = normalizeIntentPlan(
    {
      goal: "为年轻用户制作 30 秒竖版品牌视频",
      estimate: "4 个节点",
      tasks: [
        { id: "brief", title: "简报", capability: "标准文本生成", duration: "10s", kind: "text", dependsOn: [] },
        { id: "script", title: "脚本", capability: "标准文本生成", duration: "20s", kind: "text", dependsOn: ["brief"] },
        { id: "visual", title: "画面", capability: "标准图像生成", duration: "30s", kind: "image", dependsOn: ["brief"] },
        { id: "video", title: "视频", capability: "标准视频生成", duration: "30s", kind: "video", dependsOn: ["script", "visual"] },
      ],
    },
    "fallback",
  );
  assert.deepEqual(plan.tasks.at(-1).dependsOn, ["script", "visual"]);
  // 模型漏写交付物与验收清单时，规范化自动兜底合成，通用计划同样带验收门禁
  assert.ok(plan.deliverables.length > 0);
  assert.ok(plan.acceptance.length > 0);
  assert.ok(plan.acceptance.some((item) => item.text.includes("简报")));
  assert.throws(
    () =>
      normalizeIntentPlan(
        {
          goal: "cycle",
          estimate: "",
          tasks: [
            { id: "a", title: "A", capability: "x", duration: "1", kind: "text", dependsOn: ["b"] },
            { id: "b", title: "B", capability: "x", duration: "1", kind: "text", dependsOn: ["a"] },
          ],
        },
        "fallback",
      ),
    /循环/,
  );
});

test("spatial indexes keep a 1000-node viewport bounded", () => {
  const nodes = Array.from({ length: 1000 }, (_, index) => ({
    id: `n${index}`,
    title: `N${index}`,
    prompt: "",
    kind: "text",
    status: "draft",
    capabilityId: "core.capability.text",
    modelId: "unconfigured",
    x: (index % 40) * 340,
    y: Math.floor(index / 40) * 260,
  }));
  const edges = nodes.slice(1).map((node, index) => ({
    id: `e${index}`,
    source: nodes[index].id,
    target: node.id,
    sourcePort: "text",
    targetPort: "context",
    dataType: "text",
  }));
  const index = new CanvasSpatialIndex(nodes, edges);
  assert.ok(index.queryNodeIds({ minX: 0, minY: 0, maxX: 1600, maxY: 900 }).size < 100);
  assert.ok(index.queryEdgeIds({ minX: 0, minY: 0, maxX: 1600, maxY: 900 }).size < 200);
});
