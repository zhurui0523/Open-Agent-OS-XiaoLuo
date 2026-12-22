import assert from "node:assert/strict";
import test from "node:test";

const lib = "../app/lib/rebuild-artifacts.ts";

test("extracts the real stage text from duplicated output_json fields", async () => {
  const { extractRebuildText } = await import(lib);
  const text = "# 功能树\n\n- 截图\n- 标注";
  const output = {
    type: "text",
    text,
    result: text,
    data: { source: { text, streamed: true } },
  };
  assert.equal(extractRebuildText(JSON.stringify(output)), text);
  assert.equal(extractRebuildText(JSON.stringify(JSON.stringify(output))), text);
});

test("extracts a standalone html prototype from the stage 2 report", async () => {
  const { extractRebuildHtml } = await import(lib);
  const html = "<!doctype html><html><body><h1>小逻截图</h1></body></html>";
  const report = `先说结论。\n\n\`\`\`html\n${html}\n\`\`\`\n\n保存为 xiaoluo-prototype.html。`;
  assert.equal(extractRebuildHtml(report), html);
  assert.equal(extractRebuildHtml(`前缀\n${html}\n后缀`), html);
  assert.equal(extractRebuildHtml("没有 HTML"), "");
});

test("splits stage 5 code files by markdown headings", async () => {
  const { extractRebuildCodeFiles } = await import(lib);
  const report = [
    "### 1. `package.json`",
    "",
    "```json",
    '{"name":"xiaoluo-shot"}',
    "```",
    "",
    "### 2. `shared.js`",
    "",
    "```javascript",
    "module.exports = { ok: true };",
    "```",
    "",
    "### 依赖替换关系",
    "",
    "不要生成文件。",
  ].join("\n");
  const files = extractRebuildCodeFiles(report);
  assert.deepEqual(
    files.map((file) => file.name),
    ["package.json", "shared.js"],
  );
  assert.match(files[1].content, /module\.exports/);
});

test("maps node ids to the seven rebuild stages", async () => {
  const { rebuildStageFromNode } = await import(lib);
  assert.equal(rebuildStageFromNode("planned_rebuild_01_evidence_1"), 1);
  assert.equal(rebuildStageFromNode("planned_rebuild_07_adapt_1"), 7);
  assert.equal(rebuildStageFromNode("node_result_1"), 0);
});

test("extracts the stage 7 installable skill package files", async () => {
  const { extractRebuildSkillPackage } = await import(lib);
  const stage7 = [
    "## 二、产物一：`SKILL.md`",
    "",
    "```markdown",
    "---",
    "name: xiaoluo-screenshot-annotator",
    "description: 本地截图标注",
    "---",
    "",
    "# 小逻截图标注",
    "```",
    "",
    "## 三、产物二：`canvas.template.yaml`",
    "",
    "```yaml",
    "nodes:",
    "  - id: invoke",
    "```",
    "",
    "## 四、产物三：`result-routing.yaml`",
    "",
    "```yaml",
    "hostPolicy:",
    "  status: unbound",
    "```",
  ].join("\n");
  const result = extractRebuildSkillPackage(stage7);
  assert.equal(result.packageName, "xiaoluo-screenshot-annotator");
  assert.match(result.skill, /^---\nname: xiaoluo-screenshot-annotator/);
  assert.match(result.canvasTemplate, /id: invoke/);
  assert.match(result.resultRouting, /status: unbound/);
});
