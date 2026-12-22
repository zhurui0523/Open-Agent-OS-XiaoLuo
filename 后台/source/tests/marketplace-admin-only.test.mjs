import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFile(path.join(root, rel), "utf8");

test("应用/技能商城接口对非管理员只返回管理员上架内容", async () => {
  const source = await read("app/api/v2/packages/marketplace/route.ts");
  assert.match(source, /canSeeMarketplaceListing\(user, row\.platformRole\)/);
  const policy = await read("app/lib/access-policy.ts");
  assert.match(policy, /canSeeMarketplaceListing/);
  assert.match(policy, /marketplace\.viewUnlisted/);
});

test("平台动作统一走 access-policy 判定", async () => {
  const policy = await read("app/lib/access-policy.ts");
  const auth = await read("app/lib/auth.ts");
  const adminRoute = await read("app/api/v2/admin/marketplace/route.ts");
  assert.match(policy, /assertPlatformAction/);
  assert.match(auth, /assertPlatformAction\(user, "system\.admin"\)/);
  assert.match(adminRoute, /assertPlatformAction\(admin, "marketplace\.curate"\)/);
});

test("管理员商城接口全部走 requireSystemAdmin 并支持包与技能上下架", async () => {
  const source = await read("app/api/v2/admin/marketplace/route.ts");
  assert.match(source, /requireSystemAdmin\(request\)/);
  assert.match(source, /package\.publish/);
  assert.match(source, /package\.unpublish/);
  assert.match(source, /skill\.publish/);
  assert.match(source, /skill\.unpublish/);
});

test("技能轻量市场仅暴露官方与管理员上架条目", async () => {
  const source = await read("app/lib/skill-market.ts");
  assert.match(source, /OFFICIAL_PUBLISHER_ID/);
  assert.match(source, /meta\.publishedByAdmin !== true/);
  assert.match(source, /publishAdminSkillMarket/);
  assert.match(source, /unpublishAdminSkillMarket/);
});

test("前端仅系统管理员渲染商城管理入口且普通用户旧共享包不进商城", async () => {
  const source = (await read("app/components/capabilities-view.tsx")) + "\n" + (await read("app/components/marketplace-panel.tsx"));
  assert.match(source, /isSystemAdmin && category !== "workflow" && source === "shared"/);
  assert.match(source, /const ownedSharedPackageItems = isSystemAdmin/);
  assert.match(source, /添加 \/ 管理 Skill 商城/);
  assert.match(source, /添加 \/ 管理应用商城/);
  assert.match(source, /<MarketAdminDialog/);
  const dialog = await read("app/components/market-admin-dialog.tsx");
  assert.match(dialog, /\/api\/v2\/admin\/marketplace/);
  assert.match(dialog, /package\.publish/);
  assert.match(dialog, /skill\.unpublish/);
});

test("超大文件已拆出独立模块", async () => {
  const sandbox = await read("app/lib/brain-sandbox.ts");
  assert.match(sandbox, /from "\.\/workspace-paths"/);
  assert.ok(!sandbox.includes("publishAdminSkillMarket(input"), "技能市场实现应位于 skill-market.ts");
  const market = await read("app/lib/skill-market.ts");
  assert.match(market, /export async function listSkillMarket/);
  assert.match(market, /export async function publishAdminSkillMarket/);
  const view = await read("app/components/capabilities-view.tsx");
  const viewLines = view.split("\n").length;
  assert.ok(viewLines < 2000, `capabilities-view 应已瘦身，当前 ${viewLines} 行`);
  const panel = await read("app/components/marketplace-panel.tsx");
  assert.match(panel, /export function MarketplacePanel/);
  assert.ok(panel.split("\n").length < 2000, "marketplace-panel 不应再次膨胀");
  const shared = await read("app/components/capability-shared.ts");
  assert.match(shared, /export function getSkillTypeLabels/);
  assert.match(shared, /export function skillMarkdownOf/);
  assert.ok(!view.includes("function MarketplacePanel"), "MarketplacePanel 已迁移到独立模块");
});

test("模型请求构造函数独立且前端商城管理弹窗按需加载", async () => {
  const executors = await read("app/lib/kernel-executors.ts");
  assert.match(executors, /from "\.\/kernel-model-payloads"/);
  assert.ok(!executors.includes("function runningHubImageEditBody"), "请求体构造函数应在 kernel-model-payloads.ts");
  const payloads = await read("app/lib/kernel-model-payloads.ts");
  assert.match(payloads, /export function openAIChatContent/);
  assert.match(payloads, /export function runningHubImageSize/);
  assert.match(payloads, /export class ModelExecutionError/);
  const panel = await read("app/components/marketplace-panel.tsx");
  assert.match(panel, /lazy\(\(\) =>/);
  assert.match(panel, /import\("\.\/market-admin-dialog"\)/);
  assert.match(panel, /<Suspense fallback=\{null\}>/);
});

test("Kernel 任务使用条件更新原子抢占租约", async () => {
  const worker = await read("app/lib/kernel-worker.ts");
  assert.match(worker, /UPDATE xiaoluo_v2_kernel_tasks/);
  assert.match(worker, /claim\.affectedRows !== 1/);
  assert.match(worker, /lease_expires_at < CURRENT_TIMESTAMP\(3\)/);
});