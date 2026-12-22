import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

test("创建工厂与开发者中心的界面标题不再暴露 P6 / P7 里程碑代号", () => {
  const factory = read("app/components/factory-center-panel.tsx");
  const ecosystem = read("app/components/ecosystem-view.tsx");
  const section = read("app/components/os-section-view.tsx");

  assert.equal(/CREATION FACTORY\s*·\s*P\d+/i.test(factory), false);
  assert.equal(/ECOSYSTEM\s*·\s*P\d+/i.test(ecosystem), false);
  assert.equal(/P7\s*的边界/.test(ecosystem), false);
  assert.equal(/<span>\s*P\d+\s*<\/span>/.test(section), false);
});

test("工厂运行名称在界面上过滤 L5 / P6 等内部阶段代号", () => {
  const factory = read("app/components/factory-center-panel.tsx");

  assert.match(factory, /function withoutMilestoneCodes/);
  assert.match(factory, /withoutMilestoneCodes\(item\.name\)/);
  assert.match(factory, /withoutMilestoneCodes\(detail\.spec\.name\)/);
  assert.match(factory, /withoutMilestoneCodes\(detail\.spec\.goal\)/);
  assert.equal(/<b>\{detail\.publish\.packageKey\}<\/b>/.test(factory), false);
});

test("构建门禁默认收起，只显示通过数量", () => {
  const factory = read("app/components/factory-center-panel.tsx");

  assert.match(factory, /const \[showStages, setShowStages\] = useState\(false\)/);
  assert.match(factory, /factory-stage-toggle/);
  assert.match(factory, /\{showStages && \(/);
});
