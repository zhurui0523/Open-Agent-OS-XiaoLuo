import assert from "node:assert/strict";
import test from "node:test";

const lib = "../app/lib/rebuild-style-selection.ts";

test("第③站文字方案能拆成 1/2/3 三张卡", async () => {
  const { extractRebuildStyleOptions } = await import(lib);
  const text = [
    "## 风格方案一",
    "冷灰极简，低对比，细字重。",
    "- 色板：#F7F8FA / #222",
    "## 风格方案二",
    "暖白纸感，深墨绿点缀，圆角 8px。",
    "## 风格方案三",
    "自定义填空：你想要的感觉是 ____。",
    "示例：冷灰极简、暖白纸感、深色专业。",
    "## 选择提示",
    "回复 1/2/3。",
    "## 设计 Token",
    "```json",
    '{"colors":{},"typography":{},"spacing":{},"radius":{},"motion":{}}',
    "```",
  ].join("\n");
  const options = extractRebuildStyleOptions(text);
  assert.equal(options.length, 3);
  assert.equal(options[0].id, "1");
  assert.match(options[0].body, /冷灰极简/);
  assert.match(options[0].body, /#F7F8FA/);
  assert.equal(options[2].id, "3");
  assert.match(options[2].body, /自定义填空/);
  assert.doesNotMatch(options[2].body, /选择提示/);
});

test("写入已选择风格时保留原三套方案，重复选择不叠加", async () => {
  const { withRebuildStyleSelection } = await import(lib);
  const base = "## 风格方案一\nA\n## 风格方案二\nB\n## 风格方案三\nC\n## 选择提示\n回复 1/2/3";
  const once = withRebuildStyleSelection(base, "2", "");
  assert.match(once, /## 已选择风格\n- 选择：2（方案二）/);
  assert.match(once, /## 风格方案一\nA/);
  const twice = withRebuildStyleSelection(once, "3", "暖白纸感，深墨绿");
  assert.equal((twice.match(/## 已选择风格/g) ?? []).length, 1);
  assert.match(twice, /自定义描述：暖白纸感，深墨绿/);
});

test("第④站人工确认写入结论，退回必须带备注", async () => {
  const { withRebuildSpecConfirmation, missingRebuildSpecSections } = await import(lib);
  const base = "## 风格选择\n方案一\n## 宿主适配契约\nElectron";
  assert.deepEqual(missingRebuildSpecSections(base), ["## 行为用例", "## 截图基线"]);
  const full = `${base}\n## 行为用例\nA\n## 截图基线\nB`;
  assert.deepEqual(missingRebuildSpecSections(full), []);
  const confirmed = withRebuildSpecConfirmation(full, "confirm", "可以开工");
  assert.match(confirmed, /## 人工确认\n- 结论：确认\n- 备注：可以开工/);
  const rejected = withRebuildSpecConfirmation(confirmed, "reject", "补截图基线");
  assert.equal((rejected.match(/## 人工确认/g) ?? []).length, 1);
  assert.match(rejected, /结论：退回修改\n- 备注：补截图基线/);
});
