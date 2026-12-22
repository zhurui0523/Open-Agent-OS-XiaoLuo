// 8.7-ish 导图内核：md ↔ Mind Elixir 适配层，保证标题级数与列表层级不丢
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseMindmap,
  serializeMindmap,
} from "../app/lib/mindmap.ts";
import { fromMindElixir, toMindElixir } from "../app/lib/mindmap-elixir.ts";

test("单根回环：标题 # / ## 与列表层级完整保留", () => {
  const md = [
    "# 主题",
    "## 分支",
    "- 一",
    "  - 一之一",
    "### 子分支",
    "- 二",
  ].join("\n");
  const first = parseMindmap(md);
  const data = toMindElixir(first);
  assert.ok(data);
  const second = fromMindElixir(data.nodeData);
  assert.deepEqual(second, first);
  assert.equal(serializeMindmap(second), serializeMindmap(first));
});

test("多根森林：补一个总览根，回写仍保留每个原主题树", () => {
  const roots = parseMindmap(["# A", "- a1", "# B", "- b1"].join("\n"));
  const data = toMindElixir(roots);
  assert.ok(data);
  assert.equal(data.nodeData.topic, "导图总览");
  assert.deepEqual(data.nodeData.children?.map((c) => c.topic), ["A", "B"]);
  const back = fromMindElixir(data.nodeData);
  assert.equal(back.length, 2);
  assert.deepEqual(back.map((n) => n.text), ["A", "B"]);
  assert.deepEqual(back[0].children.map((c) => c.text), ["a1"]);
  assert.deepEqual(back[1].children.map((c) => c.text), ["b1"]);
});

test("新节点：没有 metadata 的节点按列表项回写，不抢占标题层级", () => {
  const roots = parseMindmap(["# 主题", "- 已有"].join("\n"));
  const data = toMindElixir(roots);
  assert.ok(data);
  data.nodeData.children?.push({ id: "new", topic: "新增", children: [] });
  const back = fromMindElixir(data.nodeData);
  const added = back[0].children.find((c) => c.text === "新增");
  assert.ok(added);
  assert.equal(added.kind, "item");
  assert.match(serializeMindmap(back), /- 新增/);
});

test("空森林：没有文件内容时不伪造根节点", () => {
  assert.equal(toMindElixir([]), null);
  assert.deepEqual(fromMindElixir({ id: "root", topic: "空" }), [
    { text: "空", kind: "heading", level: 1, children: [] },
  ]);
});
