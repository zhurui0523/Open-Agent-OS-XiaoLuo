import assert from "node:assert/strict";
import test from "node:test";

const lib = new URL("../app/lib/kernel-retry.ts", import.meta.url).href;

test("默认连带下游：沿边扩展全部后继节点", async () => {
  const { collectRetryNodeIds } = await import(lib);
  const ids = collectRetryNodeIds({
    nodeId: "04",
    includeDownstream: true,
    edges: [
      { source: "04", target: "05" },
      { source: "05", target: "06" },
      { source: "06", target: "07" },
      { source: "07", target: "elsewhere" },
    ],
  });
  assert.deepEqual(
    ids.slice().sort(),
    ["04", "05", "06", "07", "elsewhere"].sort(),
  );
});

test("只重跑当前节点：不连带第⑤站及后续", async () => {
  const { collectRetryNodeIds } = await import(lib);
  const ids = collectRetryNodeIds({
    nodeId: "04",
    includeDownstream: false,
    edges: [
      { source: "04", target: "05" },
      { source: "05", target: "06" },
    ],
  });
  assert.deepEqual(ids, ["04"]);
});
