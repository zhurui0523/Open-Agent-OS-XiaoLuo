/**
 * 5 项能力补齐闭环（第 2 轮）：
 * 愿望理解（偏好衰减/冲突优先级、主观追问、真实语料校准）
 * 目标转化（任务粒度自动拆解、跨任务变更追溯）
 * 能力发现（向量语义召回、运行期探活、能力中心搜索入口）
 * 能力创造（功能试跑自动迭代、重复创建去重/版本升级）
 * 智能协作（子 Agent 深度 >1、协作板实时推送、角色投票裁决、并行团队汇总裁决节点）
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

import {
  formatPreferencesForPrompt,
  preferenceFreshness,
  preferencePriority,
  resolvePreferenceConflicts,
} from "../app/lib/wish-preferences.ts";
import {
  deriveSubjectiveClarifications,
  diffWishPlanTasks,
  refineTaskGranularity,
} from "../app/lib/intent-analysis.ts";
import { evaluateWishCorpus, WISH_REAL_CORPUS } from "../app/lib/wish-corpus-calibration.ts";
import {
  evaluateCapabilityExecutability,
  searchCapabilityManifests,
  semanticVectorScore,
} from "../app/lib/capability-discovery.ts";
import { probeCapabilityRuntime } from "../app/lib/capability-discovery-server.ts";
import { bumpFactoryVersion, buildFactoryManifest, buildFactorySpec, validateFactoryArtifact } from "../app/lib/factory-contract.ts";
import { reviseInstructionsFromTrial, runCapabilityTrial } from "../app/lib/capability-trial.ts";
import { renderRoleCouncilResult, runRoleCouncil } from "../app/xiaoluo-brain/lib/brain/debate.ts";
import { buildChatToolSchemas } from "../app/xiaoluo-brain/lib/brain/chat-tools.ts";
import { chatToolCapabilities } from "../app/xiaoluo-brain/lib/brain/agent-ports.ts";
import { createChatAgent } from "../app/xiaoluo-brain/lib/brain/agent-host.ts";
import { FileCollabStore, subscribeCollabBoard } from "../app/lib/brain-collab-store.ts";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");
const usage = { promptTokens: 4, completionTokens: 2 };
const reply = (content, extra = {}) => ({ content, usage, ...extra });

// ---------- 愿望理解 ----------

test("偏好跨会话衰减：30 天半衰、90 天标记 stale 且保留最低权重", () => {
  const now = Date.parse("2026-12-17T00:00:00Z");
  const fresh = preferenceFreshness({ updatedAt: "2026-12-17T00:00:00Z" }, now);
  const month = preferenceFreshness({ updatedAt: "2026-11-17T00:00:00Z" }, now);
  const old = preferenceFreshness({ updatedAt: "2026-08-01T00:00:00Z" }, now);
  assert.equal(fresh.weight, 1);
  assert.ok(month.weight < fresh.weight && month.weight >= 0.49 && month.weight <= 0.51, String(month.weight));
  assert.equal(old.stale, true);
  assert.ok(old.weight >= 0.35);
  assert.ok(preferencePriority("forbidden") > preferencePriority("style"));
});

test("偏好冲突裁决：本次明确要求覆盖历史偏好，提示词写入优先级与衰减说明", () => {
  const prefs = [
    { id: "p1", workspaceId: "w", userId: "u", key: "format", label: "画幅", value: "竖版", confidence: 0.9, updatedAt: "2026-12-10T00:00:00Z" },
    { id: "p2", workspaceId: "w", userId: "u", key: "forbidden", label: "禁用词", value: "极限词", confidence: 0.9, updatedAt: "2026-12-10T00:00:00Z" },
    { id: "p3", workspaceId: "w", userId: "u", key: "style", label: "风格", value: "极简", confidence: 0.6, updatedAt: "2026-08-01T00:00:00Z" },
  ];
  const resolved = resolvePreferenceConflicts(prefs, "这次改成16:9横版输出");
  assert.equal(resolved.active.some((item) => item.id === "p1"), false);
  assert.equal(resolved.overridden[0].preference.id, "p1");
  assert.equal(resolved.active.some((item) => item.id === "p2"), true);
  const prompt = formatPreferencesForPrompt(prefs, "这次改成16:9横版输出");
  assert.match(prompt, /本次明确要求已覆盖历史偏好/);
  assert.match(prompt, /高优先级/);
  assert.match(prompt, /已衰减/);
  assert.match(prompt, /禁用词/);
});

test("主观模糊需求主动追问 + 真实用户语料校准", () => {
  const visual = deriveSubjectiveClarifications("做张海报，要高级感");
  assert.ok(visual.length >= 1 && visual.length <= 2);
  assert.equal(visual.every((gap) => gap.required === false), true);
  assert.equal(deriveSubjectiveClarifications("做个16:9极简蓝白商务海报").length, 0);
  const report = evaluateWishCorpus();
  assert.ok(WISH_REAL_CORPUS.length >= 20);
  assert.equal(report.accuracy, 1, JSON.stringify(report.failures, null, 2));
});

// ---------- 目标转化 ----------

test("目标转化：粗粒度任务按交付物自动拆解 + 跨任务目标变更追溯", async () => {
  const base = buildFactorySpec("skill", "做一个产品发布包，包含海报和文案");
  assert.ok(base.slug);
  const result = refineTaskGranularity(
    [
      {
        id: "t1",
        title: "完成产品发布包",
        kind: "document",
        capability: "标准文本生成",
        dependsOn: [],
        deliverableRefs: [1, 2],
        acceptanceRefs: ["a1"],
        parameters: {},
      },
    ],
    ["发布海报图片", "发布文案文档"],
  );
  assert.equal(result.splitCount, 1);
  assert.equal(result.tasks.length, 2);
  assert.deepEqual(result.tasks.map((task) => task.deliverableRefs?.[0]), [1, 2]);
  assert.equal(result.tasks[0].kind, "image");
  assert.equal(result.tasks[1].id, "t1");
  assert.equal(result.tasks[1].dependsOn.includes(result.tasks[0].id), true);

  const change = diffWishPlanTasks(
    { tasks: [{ id: "t1", title: "写发布文案", capability: "标准文本生成" }] },
    { tasks: [{ id: "t1", title: "写发布文案", capability: "标准文本生成" }, { id: "t2", title: "生成发布海报", capability: "图片生成" }] },
  );
  assert.equal(change.added.length, 1);
  assert.match(change.added[0], /生成发布海报/);
  const changed = diffWishPlanTasks(
    { tasks: [{ title: "写发布文案" }] },
    { tasks: [{ title: "写发布文案并生成配图" }] },
  );
  assert.equal(changed.changed.length, 1);
  const route = await source("app/api/v2/intent/messages/route.ts");
  assert.match(route, /diffWishPlanTasks/);
  assert.match(route, /任务变更：/);
});

// ---------- 能力发现 ----------

function manifest(overrides = {}) {
  return {
    protocol: "agentos.manifest/v0.1",
    kind: "workflow",
    id: "pkg-kv",
    packageId: "pkg-kv",
    packageKey: "user.workflow.kv",
    name: "品牌视觉生产",
    version: "1.0.0",
    description: "从品牌 brief 生成主视觉 KV 与延展",
    lifecycle: "enabled",
    enabled: true,
    health: "healthy",
    trust: "verified",
    accessScope: "personal",
    permissions: [],
    runtime: { type: "model" },
    capabilities: [
      {
        id: "cap-kv",
        key: "kv.main",
        title: "主视觉设计",
        description: "输出品牌 KV 画面",
        contributionType: "skill",
        modality: "image",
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

test("能力发现：概念向量语义召回 + 静态可执行性 + 真实探活", async () => {
  const manifests = [manifest()];
  const points = semanticVectorScore("帮我做一张宣传配图", "品牌视觉生产 从品牌 brief 生成主视觉 KV 与延展 主视觉设计");
  assert.ok(points >= 0.16, "配图与主视觉应通过概念向量产生语义相关度: " + points);
  const found = searchCapabilityManifests(manifests, { query: "帮我做一张宣传配图" });
  assert.equal(found.matches[0].name, "品牌视觉生产");
  assert.ok((found.matches[0].semanticScore ?? 0) > 0);
  assert.ok(found.matches[0].reasons.some((reason) => /语义向量召回/.test(reason)));
  assert.equal(found.matches[0].executionReady, true);

  const broken = evaluateCapabilityExecutability(manifest({ health: "failed", runtime: { type: "remote-api" } }));
  assert.equal(broken.ready, false);
  assert.equal(broken.checks.some((check) => /健康状态异常/.test(check)), true);
  assert.equal(broken.checks.some((check) => /缺少入口/.test(check)), true);

  let calledUrl = "";
  const probed = await probeCapabilityRuntime(
    { health: "healthy", runtime: { type: "remote-api", healthPath: "http://example.test/health" }, capabilities: [{ enabled: true }] },
    {
      fetchImpl: async (url) => {
        calledUrl = String(url);
        return new Response("ok", { status: 200 });
      },
    },
  );
  assert.equal(calledUrl, "http://example.test/health");
  assert.equal(probed.status, "ready");
  const down = await probeCapabilityRuntime(
    { health: "healthy", runtime: { type: "remote-api", healthPath: "http://example.test/health" } },
    { fetchImpl: async () => { throw new Error("ECONNREFUSED"); } },
  );
  assert.equal(down.status, "unavailable");
  assert.match(down.detail, /ECONNREFUSED/);

  const [panel, hub, route, searchBox] = await Promise.all([
    source("app/components/capability-discovery-panel.tsx"),
    source("app/components/capability-hub-view.tsx"),
    source("app/api/v2/capabilities/discover/route.ts"),
    source("app/components/os-search-box.tsx"),
  ]);
  assert.match(panel, /\/api\/v2\/capabilities\/discover/);
  assert.match(panel, /probeRuntime: true/);
  assert.match(panel, /语义/);
  assert.match(hub, /<OsSearchBox workspaceId=\{os\.workspaceId\} \/>/);
  assert.match(searchBox, /\/api\/v2\/capabilities\/discover/);
  assert.match(searchBox, /probeRuntime: true/);
  assert.match(searchBox, /语义/);
  assert.match(route, /probeRuntime/);
});

// ---------- 能力创造 ----------

test("能力创造：版本升级复用 + 功能试跑失败后自动迭代改写指令", async () => {
  assert.equal(bumpFactoryVersion("1.0.0"), "1.1.0");
  assert.equal(bumpFactoryVersion("2.3.4"), "2.4.0");
  assert.equal(bumpFactoryVersion("bad"), "1.1.0");
  const spec = buildFactorySpec("skill", "写一条新品文案");
  spec.version = "1.1.0";
  spec.packageId = "factory.skill.write-copy.abc";
  const built = buildFactoryManifest(spec);
  assert.equal(built.id, "factory.skill.write-copy.abc");
  assert.equal(built.version, "1.1.0");
  assert.ok(validateFactoryArtifact({ kind: "skill", manifest: built, spec }).integritySha256);

  const revised = reviseInstructionsFromTrial("写文案", [{ text: "包含「春日限定」", reason: "未出现" }]);
  assert.match(revised, /自动返工补充/);
  assert.match(revised, /春日限定/);

  const prompts = [];
  const trial = await runCapabilityTrial({
    instructions: "写文案",
    sampleTask: "写一条新品文案",
    acceptance: ["包含「春日限定」"],
    maxAttempts: 1,
    reviseInstructions: (instructions, failed) => reviseInstructionsFromTrial(instructions, failed),
    solve: async (prompt) => {
      prompts.push(prompt);
      return prompts.length === 1 ? "新品上市，欢迎大家选购" : "春日限定新品上市";
    },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /自动返工补充/);
  assert.equal(trial.passed, true);
  assert.equal(trial.specIterations, 1);
  assert.match(trial.revisedInstructions ?? "", /自动返工补充/);

  const [factory, contract] = await Promise.all([
    source("app/lib/factory.ts"),
    source("app/lib/factory-contract.ts"),
  ]);
  assert.match(factory, /mode: "version_upgrade"/);
  assert.match(factory, /mode: "duplicate_reuse"/);
  assert.match(factory, /bumpFactoryVersion/);
  assert.match(factory, /trial\.revisedInstructions/);
  assert.match(contract, /packageId\?: string/);
});

// ---------- 智能协作 ----------

test("智能协作：角色辩论 + 投票计票 + 主持人冲突裁决", async () => {
  const prompts = [];
  const result = await runRoleCouncil({
    model: "stub",
    topic: "新品发布先做视频还是海报",
    roles: [
      { id: "researcher", label: "研究员", prompt: "看数据" },
      { id: "coder", label: "实现者", prompt: "看成本" },
      { id: "reviewer", label: "审查者", prompt: "看风险" },
    ],
    callLLM: async (req) => {
      const sys = String(req.messages[0].content);
      const user = String(req.messages[1].content);
      prompts.push({ sys, user });
      if (sys.includes("主持人")) {
        return reply("采纳提案2并吸收提案1的分发节奏；风险项保留少数派意见。");
      }
      if (sys.includes("投票")) {
        return reply("选择：2；理由：成本更稳");
      }
      if (sys.includes("研究员")) return reply("先做海报测点击");
      if (sys.includes("实现者")) return reply("先做短视频打爆款");
      return reply("先小成本 A/B 再放量");
    },
  });
  assert.equal(result.proposals.length, 3);
  assert.equal(result.votes.length, 3);
  assert.equal(result.winner, "2");
  assert.equal(result.tied, false);
  assert.equal(result.tally[0].choice, "2");
  assert.equal(result.tally[0].votes, 3);
  assert.match(renderRoleCouncilResult(result), /角色投票/);
  assert.match(renderRoleCouncilResult(result), /主持人裁决/);
  assert.equal(prompts.some((item) => /提案 1/.test(item.user)), true);

  const tie = await runRoleCouncil({
    model: "stub",
    topic: "方案取舍",
    roles: [{ id: "a", label: "甲" }, { id: "b", label: "乙" }],
    callLLM: async (req) => {
      const sys = String(req.messages[0].content);
      if (sys.includes("主持人")) return reply("平票，按证据充分度采纳提案1，保留提案2作为备选。");
      if (sys.includes("投票")) return reply(sys.includes("甲") ? "选择：1；理由：稳" : "选择：2；理由：快");
      return reply("提案内容 " + (sys.includes("甲") ? "A" : "B"));
    },
  });
  assert.equal(tie.tied, true);
  assert.equal(tie.winner, undefined);
  assert.match(renderRoleCouncilResult(tie), /平票/);

  const schemas = buildChatToolSchemas(chatToolCapabilities({ callLLM: async () => reply(""), postUI: () => {} }));
  const debateSchema = schemas.find((item) => item.function?.name === "debate_ideas");
  assert.ok(debateSchema?.function?.parameters?.properties?.mode);
  assert.ok(debateSchema?.function?.parameters?.properties?.roles);
  const agentSource = await source("app/xiaoluo-brain/lib/brain/chat-agent.ts");
  assert.match(agentSource, /runRoleCouncil/);
});

test("智能协作：协作板实时订阅推送（同进程 pubsub + SSE 路由）", async () => {
  const userId = "pubsub-test-" + Date.now();
  const conv = "conv-1";
  const snapshots = [];
  const unsubscribe = subscribeCollabBoard(userId, conv, (snapshot) => snapshots.push(snapshot));
  const store = new FileCollabStore(userId, conv);
  const board = {
    conversationId: conv,
    nodes: [{ id: "n1", role: "researcher", label: "研究员", task: "查资料", status: "running" }],
    entries: [],
    updatedAt: new Date().toISOString(),
  };
  store.save(board);
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].nodes[0].task, "查资料");
  store.save({ ...board, entries: [{ id: "m1", kind: "note", from: "researcher", to: "all", text: "发现1", at: new Date().toISOString() }] });
  assert.equal(snapshots.length, 2);
  unsubscribe();
  store.save({ ...board, entries: [] });
  assert.equal(snapshots.length, 2, "取消订阅后不再收到推送");
  const route = await source("app/api/v2/brain/collab/stream/route.ts");
  assert.match(route, /text\/event-stream/);
  assert.match(route, /subscribeCollabBoard/);
  assert.match(route, /requireUser/);
});

test("智能协作：子 Agent 支持 2 层嵌套，超过 maxDepth 拒绝继续下派", async () => {
  const modelCalls = [];
  let parentTurn = 0;
  const ports = {
    callLLM: async (req) => {
      const sys = String(req.messages[0].content);
      const user = String(req.messages.find((m) => m.role === "user")?.content ?? "");
      modelCalls.push({ sys: sys.slice(0, 40), user: user.slice(0, 60) });
      if (!sys.includes("子 Agent")) {
        parentTurn += 1;
        if (parentTurn === 1) {
          return reply("", { toolCalls: [{ id: "p1", name: "dispatch_subagent", arguments: { task: "子任务A：请再细分" } }], finishReason: "tool_calls" });
        }
        return reply("根任务完成");
      }
      if (user.includes("孙任务B")) {
        return reply("孙结论：资料已查完");
      }
      if (user.includes("子任务A")) {
        const toolCount = req.messages.filter((m) => m.role === "tool").length;
        if (toolCount === 0) {
          return reply("", { toolCalls: [{ id: "c1", name: "dispatch_subagent", arguments: { task: "孙任务B：只查事实" } }], finishReason: "tool_calls" });
        }
        return reply("子结论：" + String(req.messages.find((m) => m.role === "tool")?.content ?? "").slice(-40));
      }
      return reply("结束");
    },
    postUI: () => {},
    subagent: { maxDepth: 2, write: false },
  };
  const agent = createChatAgent({ ports, model: "stub-model", conversationId: "cid-depth2" });
  await agent.reply("根任务：多级派发测试");
  const all = modelCalls.map((item) => item.user).join("\n");
  assert.match(all, /子任务A/);
  assert.match(all, /孙任务B/, "第 2 层子 Agent 应被真正派发: " + all);
  const toolMessages = agent.serialize().messages.filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n");
  assert.match(toolMessages, /孙结论/);

  // maxDepth=1 时第二层不允许
  const calls1 = [];
  let rootTurn = 0;
  const shallowPorts = {
    callLLM: async (req) => {
      const sys = String(req.messages[0].content);
      const user = String(req.messages.find((m) => m.role === "user")?.content ?? "");
      calls1.push(user.slice(0, 40));
      if (!sys.includes("子 Agent")) {
        rootTurn += 1;
        return rootTurn === 1
          ? reply("", { toolCalls: [{ id: "r1", name: "dispatch_subagent", arguments: { task: "子任务C：继续派" } }], finishReason: "tool_calls" })
          : reply("完成");
      }
      const toolCount = req.messages.filter((m) => m.role === "tool").length;
      if (toolCount === 0) {
        return reply("", { toolCalls: [{ id: "g1", name: "dispatch_subagent", arguments: { task: "孙任务D：不应派出" } }], finishReason: "tool_calls" });
      }
      return reply("子层收尾");
    },
    postUI: () => {},
    subagent: { maxDepth: 1, write: false },
  };
  const shallow = createChatAgent({ ports: shallowPorts, model: "stub-model", conversationId: "cid-depth1" });
  await shallow.reply("根任务：深度限制测试");
  assert.equal(calls1.some((text) => /孙任务D/.test(text)), false, "maxDepth=1 不得出现第 2 层派发");
  assert.equal(calls1.filter((text) => /子任务C/.test(text)).length >= 1, true);
});

test("智能协作：并行团队内置最终汇总/冲突裁决节点 + 服务端深度 2", async () => {
  const [runtime, ports] = await Promise.all([
    source("app/lib/agent-runtime.ts"),
    source("app/xiaoluo-brain/lib/brain/server-ports.ts"),
  ]);
  assert.match(runtime, /const summaryNode: CanvasNode \| null/);
  assert.match(runtime, /id: "agent\.team\.summary"/);
  assert.match(runtime, /title: "团队汇总与冲突裁决"/);
  assert.match(runtime, /agentTeamSummary: true/);
  assert.match(runtime, /target: summaryNode\.id/);
  assert.match(runtime, /teamSummaryNodeId/);
  assert.match(ports, /subagent: \{ maxDepth: 2, write: true \}/);
});

