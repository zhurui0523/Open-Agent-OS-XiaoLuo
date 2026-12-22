import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  findMindNode,
  layoutMindmap,
  parseMindmap,
  renameMindNode,
  serializeMindmap,
  MINDMAP_NODE_H,
} from "../app/lib/mindmap.ts";

test("解析：# 标题与缩进列表混排成一棵树", () => {
  const roots = parseMindmap([
    "# 重建小计工具",
    "## 功能面",
    "- 添加条目",
    "  - 回车提交",
    "- 删除条目",
    "## 数据面",
    "- localStorage",
  ].join("\n"));
  assert.equal(roots.length, 1);
  assert.equal(roots[0].text, "重建小计工具");
  assert.equal(roots[0].kind, "heading");
  assert.equal(roots[0].level, 1);
  assert.deepEqual(roots[0].children.map((c) => c.text), ["功能面", "数据面"]);
  const 功能面 = roots[0].children[0];
  assert.deepEqual(功能面.children.map((c) => c.text), ["添加条目", "删除条目"]);
  assert.deepEqual(功能面.children[0].children.map((c) => c.text), ["回车提交"]);
});

test("解析：多个顶层主题成森林；围栏代码块不进图", () => {
  const roots = parseMindmap([
    "# A",
    "- a1",
    "```",
    "- 不是节点",
    "# 不是标题",
    "```",
    "# B",
    "- b1",
  ].join("\n"));
  assert.deepEqual(roots.map((r) => r.text), ["A", "B"]);
  assert.deepEqual(roots[0].children.map((c) => c.text), ["a1"]);
  assert.deepEqual(roots[1].children.map((c) => c.text), ["b1"]);
});

test("回环：parse → serialize → parse 树形稳定，标题级数不丢", () => {
  const md = [
    "# 主题",
    "## 分支",
    "- 一",
    "  - 一之一",
    "### 子分支",
    "- 二",
  ].join("\n");
  const once = parseMindmap(md);
  const twice = parseMindmap(serializeMindmap(once));
  assert.deepEqual(twice, once);
  assert.equal(serializeMindmap(twice), serializeMindmap(once));
  const 分支 = twice[0].children[0];
  const 子分支 = 分支.children.find((c) => c.text === "子分支");
  assert.equal(子分支.level, 3);
  assert.deepEqual(分支.children.map((c) => c.text), ["一", "子分支"]);
});

test("布局：根在左、子在右一列，父垂直居中于可见子块，边连接母右缘与子左缘", () => {
  const roots = parseMindmap(["# R", "- a", "- b", "  - b1"].join("\n"));
  const lay = layoutMindmap(roots, new Set());
  const byId = Object.fromEntries(lay.nodes.map((n) => [n.id, n]));
  assert.equal(byId["0"].depth, 0);
  assert.equal(byId["0.0"].depth, 1);
  assert.equal(byId["0.1.0"].depth, 2);
  assert.ok(byId["0.0"].x > byId["0"].x + byId["0"].w, "子列要在根节点右缘之外");
  assert.equal(byId["0.0"].x, byId["0.1"].x, "同深度共用一列");
  const aCenter = byId["0.0"].y + MINDMAP_NODE_H / 2;
  const bCenter = byId["0.1"].y + MINDMAP_NODE_H / 2;
  const 期望父中心 = (aCenter + bCenter) / 2;
  assert.ok(Math.abs(byId["0"].y + MINDMAP_NODE_H / 2 - 期望父中心) < 0.01);
  const edge = lay.edges.find((e) => e.id === "0->0.1");
  assert.equal(edge.x1, byId["0"].x + byId["0"].w);
  assert.equal(edge.y2, bCenter);
  assert.ok(lay.width > 0 && lay.height > 0);
});

test("布局：折叠只藏子树，角标仍报全部子数", () => {
  const roots = parseMindmap(["# R", "- a", "  - a1", "  - a2", "- b"].join("\n"));
  const 展开 = layoutMindmap(roots, new Set());
  assert.equal(展开.nodes.length, 5);
  assert.equal(展开.edges.length, 4);
  const 折叠 = layoutMindmap(roots, new Set(["0.0"]));
  assert.deepEqual(折叠.nodes.map((n) => n.id).sort(), ["0", "0.0", "0.1"]);
  assert.equal(折叠.edges.length, 2);
  const a = 折叠.nodes.find((n) => n.id === "0.0");
  assert.equal(a.collapsed, true);
  assert.equal(a.childCount, 2);
});

test("编辑：renameMindNode 不可替换文本，findMindNode 按布局 id 定位", () => {
  const roots = parseMindmap(["# R", "- a", "  - a1"].join("\n"));
  assert.equal(findMindNode(roots, "0.1.0"), null);
  assert.equal(findMindNode(roots, "0.0").text, "a");
  const next = renameMindNode(roots, "0.0", "改成 B");
  assert.equal(findMindNode(next, "0.0").text, "改成 B");
  assert.equal(findMindNode(roots, "0.0").text, "a", "原森林不能被改动");
  assert.deepEqual(findMindNode(next, "0.1.0"), findMindNode(roots, "0.1.0"));
});

test("接线事实：导图与原型作为内置应用在插件台运行，seed 里躺着两条官方技能", async () => {
  const dockSource = await readFile(new URL("../app/components/brain-result-dock.tsx", import.meta.url), "utf8");
  const hubSource = await readFile(new URL("../app/components/plugins-hub-panel.tsx", import.meta.url), "utf8");
  assert.match(dockSource, /mainTab === "artifact"/);
  assert.match(dockSource, /artifactView === "document"/);
  assert.match(dockSource, /imageArtifacts\.length/);
  assert.match(hubSource, /<MindmapView/, "插件台没接导图渲染组件");
  assert.match(hubSource, /<PrototypeView/, "插件台没接原型渲染组件");
  assert.doesNotMatch(dockSource, /tab: "mindmap"/, "导图不应再占顶级页签");
  assert.doesNotMatch(dockSource, /tab: "prototype"/, "原型不应再占顶级页签");
  const { SEED_SKILLS } = await import("../app/lib/seed-skills.ts");
  const names = SEED_SKILLS.map((s) => s.name);
  assert.ok(names.includes("prototype-studio"), "官方技能缺 prototype-studio");
  assert.ok(names.includes("mindmap"), "官方技能缺 mindmap");
});
