import assert from "node:assert/strict";
import test from "node:test";
import { matchRoleToManifests, normalizeTeamDesign } from "../app/lib/dce.ts";

function manifest(overrides) {
  return {
    protocol: "agentos.manifest/v0.1",
    kind: "agent",
    id: "pkg_1",
    packageId: "pkg_1",
    packageKey: "pkg_1",
    name: "分镜导演",
    version: "1.0.0",
    description: "负责广告分镜脚本与镜头设计",
    lifecycle: "active",
    enabled: true,
    health: "healthy",
    trust: "reviewed",
    accessScope: "workspace",
    permissions: [],
    runtime: { type: "declarative" },
    capabilities: [
      {
        id: "cap_1",
        key: "cap_1",
        title: "分镜导演",
        description: "输出分镜表与镜头提示词",
        contributionType: "agent",
        modality: "text",
        enabled: true,
        executionMode: "model",
        inputSchema: {},
        outputSchema: {},
        uiSchema: {},
        modelRequirements: {},
      },
    ],
    source: "package",
    ...overrides,
  };
}

test("团队设计门禁：少于 2 个角色不算有效设计", () => {
  assert.equal(
    normalizeTeamDesign({ roles: [{ name: "创意总监", responsibility: "负责创意" }] }, "广告公司", 5),
    null,
  );
});

test("团队设计规范化：去重、裁剪超长、默认 kind", () => {
  const design = normalizeTeamDesign(
    {
      company: "AI 广告公司",
      workflow: ["接单", "创意", "制作", "交付"],
      roles: [
        { name: "创意总监", responsibility: "统筹创意方向并对结果负责", keywords: ["创意", "策略"], kind: "agent" },
        { name: "创意总监", responsibility: "重复角色应被去掉" },
        { name: "视频制作", responsibility: "生成并打磨成片", keywords: ["视频", "剪辑"], kind: "skill" },
        { name: "客户经理", responsibility: "对接需求与交付", kind: "weird" },
      ],
    },
    "广告公司",
    2,
  );
  assert.ok(design);
  assert.equal(design.company, "AI 广告公司");
  assert.equal(design.roles.length, 2);
  assert.equal(design.roles[0].name, "创意总监");
  assert.equal(design.roles[1].kind, "skill");
});

test("团队设计：名称缺省回退、kind 非 skill 一律按 agent", () => {
  const design = normalizeTeamDesign(
    {
      roles: [
        { name: "统筹", responsibility: "拆解任务" },
        { name: "交付质检", responsibility: "核对完工标准", kind: "weird" },
      ],
    },
    "AI广告公司愿望",
    5,
  );
  assert.equal(design.company, "AI广告公司愿望");
  assert.equal(design.roles[1].kind, "agent");
});

test("缺角色匹配：岗位职责/关键词命中现成能力就复用，泛词不硬凑", () => {
  const manifests = [manifest()];
  const hit = matchRoleToManifests(
    { name: "分镜导演", responsibility: "广告分镜脚本与镜头设计", keywords: ["分镜", "镜头"], kind: "agent" },
    manifests,
  );
  assert.equal(hit?.capability.id, "cap_1");
  const miss = matchRoleToManifests(
    { name: "财务出纳", responsibility: "负责报销与银行对账", keywords: ["财务", "报销"], kind: "agent" },
    manifests,
  );
  assert.equal(miss, null);
});
test("team card is wired from DCE design through SSE/history to the console", async () => {
  const { readFile } = await import("node:fs/promises");
  const root = new URL("../", import.meta.url);
  const types = await readFile(new URL("app/types.ts", root), "utf8");
  assert.match(types, /export interface WishTeam /);
  assert.match(types, /export interface WishTeamMember /);
  assert.match(types, /team\?: WishTeam;/);

  const route = await readFile(new URL("app/api/v2/intent/messages/route.ts", root), "utf8");
  assert.match(route, /workflow: rawWorkflow/);
  assert.match(route, /completionCriteria: rawCriteria/);
  assert.match(route, /responsibility:/);
  assert.match(route, /rawAuthoring\.mode === "llm"/);

  const hook = await readFile(new URL("app/hooks/use-intent-os.ts", root), "utf8");
  assert.match(hook, /function parseTeamMetadata/);
  assert.match(hook, /metadata\.team/);
  assert.ok((hook.match(/parseTeamMetadata\(/g) ?? []).length >= 4, "SSE + 两条历史恢复路径都要解析 team");

  const consoleSource = await readFile(new URL("app/components/intent-console.tsx", root), "utf8");
  assert.match(consoleSource, /renderTeamCard/);
  assert.match(consoleSource, /team-card/);
  assert.match(consoleSource, /findTaskExecutor/);
  assert.match(consoleSource, /plan-task-executor/);
  assert.match(consoleSource, /LLM 撰写/);

  const css = await readFile(new URL("app/globals.css", root), "utf8");
  assert.match(css, /\.team-card \{/);
  assert.match(css, /\.plan-task-executor \{/);
});
