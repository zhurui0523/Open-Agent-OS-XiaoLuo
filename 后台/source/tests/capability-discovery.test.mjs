/**
 * 能力发现：统一 Manifest 之上的自然语言检索（全部类型 + 命中理由 + 下一步用法），
 * 以及在对话中通过 discover_capabilities 工具按工作区可见能力检索。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  actionHintFor,
  discoveryTokens,
  formatCapabilityDiscovery,
  searchCapabilityManifests,
} from "../app/lib/capability-discovery.ts";
import { buildChatToolSchemas } from "../app/xiaoluo-brain/lib/brain/chat-tools.ts";
import { chatToolCapabilities } from "../app/xiaoluo-brain/lib/brain/agent-ports.ts";
import { createChatAgent } from "../app/xiaoluo-brain/lib/brain/agent-host.ts";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

function manifest(overrides = {}) {
  return {
    protocol: "agentos.manifest/v0.1",
    kind: "skill",
    id: "pkg-weekly",
    packageId: "pkg-weekly",
    packageKey: "user.skill.weekly",
    name: "weekly-report",
    version: "1.0.0",
    description: "汇总本周数据并生成周报，输出 Excel 表格",
    lifecycle: "enabled",
    enabled: true,
    health: "healthy",
    trust: "verified",
    accessScope: "personal",
    permissions: [],
    runtime: { type: "model" },
    capabilities: [
      {
        id: "cap-weekly",
        key: "weekly.main",
        title: "周报生成",
        description: "把本周工作数据整理为周报",
        contributionType: "skill",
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

const MANIFESTS = [
  manifest(),
  manifest({
    kind: "agent",
    id: "pkg-research-agent",
    packageId: "pkg-research-agent",
    packageKey: "user.agent.research",
    name: "深度研究员",
    description: "负责行业调研、竞品分析与资料汇总，输出研究报告",
    capabilities: [
      {
        id: "cap-research",
        key: "research.main",
        title: "竞品调研",
        description: "检索并对比竞品信息",
        contributionType: "skill",
        modality: "text",
        enabled: true,
        executionMode: "model",
        inputSchema: {},
        outputSchema: {},
        uiSchema: {},
        modelRequirements: {},
      },
    ],
  }),
  manifest({
    kind: "workflow",
    id: "pkg-brand-flow",
    packageId: "pkg-brand-flow",
    packageKey: "user.workflow.brand",
    name: "品牌主视觉生产",
    description: "从品牌 brief 到主视觉海报的完整工作流",
    capabilities: [
      {
        id: "cap-brand",
        key: "brand.kv",
        title: "品牌主视觉",
        description: "生成品牌主视觉海报与延展物料",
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
  }),
  manifest({
    kind: "app",
    id: "pkg-cad-app",
    packageId: "pkg-cad-app",
    packageKey: "user.app.cad",
    name: "CADStudio",
    description: "三维建模与 CAD 导出应用",
    capabilities: [],
  }),
  manifest({
    kind: "plugin",
    id: "pkg-legacy",
    packageId: "pkg-legacy",
    packageKey: "user.plugin.legacy",
    name: "旧版周报插件",
    description: "周报生成旧插件",
    lifecycle: "disabled",
    enabled: false,
  }),
  manifest({
    kind: "skill",
    id: "pkg-removed",
    packageId: "pkg-removed",
    packageKey: "user.skill.removed",
    name: "已卸载周报技能",
    description: "周报生成技能（已卸载）",
    lifecycle: "removed",
    enabled: false,
  }),
];

test("检索：按任务描述命中统一 Manifest 多种类型，带分数与命中理由", () => {
  const result = searchCapabilityManifests(MANIFESTS, { query: "帮我写本周周报并汇总数据" });
  assert.equal(result.matches[0].name, "weekly-report");
  assert.equal(result.matches[0].kind, "skill");
  assert.ok(result.matches[0].score > 0);
  assert.ok(result.matches[0].reasons.some((r) => /周报|关键词|能力/.test(r)));
  assert.match(result.matches[0].actionHint, /load_skill/);
  assert.equal(result.matches.some((m) => m.name === "已卸载周报技能"), false, "removed 永远不出现");
  assert.equal(result.matches.some((m) => m.name === "旧版周报插件"), false, "停用默认不出现");
});

test("检索：能力标题/名称精确命中、类型过滤与停用可选", () => {
  const visual = searchCapabilityManifests(MANIFESTS, { query: "做一张品牌主视觉海报" });
  assert.equal(visual.matches[0].name, "品牌主视觉生产");
  assert.equal(visual.matches[0].kind, "workflow");
  assert.ok(visual.matches[0].reasons.some((r) => /品牌主视觉|名称/.test(r)));

  const agentsOnly = searchCapabilityManifests(MANIFESTS, { query: "调研竞品", kinds: ["agent"] });
  assert.equal(agentsOnly.matches[0].name, "深度研究员");
  assert.equal(agentsOnly.matches.every((m) => m.kind === "agent"), true);

  const withDisabled = searchCapabilityManifests(MANIFESTS, {
    query: "周报",
    includeDisabled: true,
  });
  assert.equal(withDisabled.matches.some((m) => m.name === "旧版周报插件"), true);
  assert.equal(withDisabled.matches.some((m) => m.name === "已卸载周报技能"), false);
});

test("检索：空查询浏览全部可用能力；不相关查询不硬推；文本格式含下一步", () => {
  const browse = searchCapabilityManifests(MANIFESTS, { query: "" });
  assert.equal(browse.browse, true);
  assert.equal(browse.matches.length, 4, "只列 4 个可用能力（排除停用/卸载）");
  assert.equal(browse.matches.some((m) => m.kind === "app"), true);

  const none = searchCapabilityManifests(MANIFESTS, { query: "今天广州天气怎么样" });
  assert.equal(none.matches.length, 0);
  assert.match(none.note, /没有匹配/);

  const text = formatCapabilityDiscovery(visualResult(), 5);
  assert.match(text, /能力发现「做一张品牌主视觉海报」/);
  assert.match(text, /品牌主视觉生产/);
  assert.match(text, /下一步：/);

  assert.ok(discoveryTokens("做一张 品牌主视觉海报 v2").includes("品牌"));
  assert.match(actionHintFor("app", "CADStudio"), /应用/);
});

function visualResult() {
  return searchCapabilityManifests(MANIFESTS, { query: "做一张品牌主视觉海报" });
}

test("大脑接线：discover_capabilities 随端口注册，调用后把检索结果回灌模型", async () => {
  const withPort = chatToolCapabilities({
    callLLM: async () => ({ content: "", usage: { promptTokens: 0, completionTokens: 0 } }),
    postUI: () => {},
    discoverCapabilities: async () => "能力发现「做周报」：命中 weekly-report",
  });
  assert.equal(withPort.capabilityDiscoveryEnabled, true);
  const schemas = buildChatToolSchemas(withPort).map((s) => s.function?.name);
  assert.ok(schemas.includes("discover_capabilities"));

  const withoutPort = chatToolCapabilities({
    callLLM: async () => ({ content: "", usage: { promptTokens: 0, completionTokens: 0 } }),
    postUI: () => {},
  });
  assert.equal(withoutPort.capabilityDiscoveryEnabled, false);
  const schemasWithout = buildChatToolSchemas(withoutPort).map((s) => s.function?.name);
  assert.equal(schemasWithout.includes("discover_capabilities"), false);

  const calls = [];
  const requests = [];
  let step = 0;
  const ports = {
    callLLM: async (req) => {
      requests.push(req);
      step += 1;
      if (step === 1) {
        return {
          content: "",
          toolCalls: [
            {
              id: "c1",
              name: "discover_capabilities",
              arguments: { query: "做周报", kinds: ["skill"], limit: 3 },
            },
          ],
          usage: { promptTokens: 10, completionTokens: 5 },
        };
      }
      return { content: "找到 weekly-report 技能，可以生成周报。", usage: { promptTokens: 12, completionTokens: 6 } };
    },
    postUI: () => {},
    discoverCapabilities: async (req) => {
      calls.push(req);
      const result = searchCapabilityManifests(MANIFESTS, req);
      return formatCapabilityDiscovery(result, req.limit);
    },
  };
  const agent = createChatAgent({ ports, model: "stub-model", conversationId: "cid-discover" });
  await agent.reply("有没有能做周报的能力？");

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { query: "做周报", kinds: ["skill"], limit: 3 });
  const toolMessage = requests[1].messages.find((m) => m.role === "tool");
  assert.ok(toolMessage, "工具结果必须回到下一轮模型上下文");
  assert.match(String(toolMessage.content), /weekly-report/);
  assert.match(agent.journal.all().map((e) => e.note).join("\n"), /discover_capabilities/);
});

test("源码接线：发现 API 与大脑服务端端口共用统一过滤检索实现", async () => {
  const [route, helper, serverPorts, tools, agent] = await Promise.all([
    source("app/api/v2/capabilities/discover/route.ts"),
    source("app/lib/capability-discovery-server.ts"),
    source("app/xiaoluo-brain/lib/brain/server-ports.ts"),
    source("app/xiaoluo-brain/lib/brain/chat-tools.ts"),
    source("app/xiaoluo-brain/lib/brain/chat-agent.ts"),
  ]);
  assert.match(route, /requireUser/);
  assert.match(route, /requireRequestedWorkspace/);
  assert.match(route, /requireWorkspaceAccess/);
  assert.match(route, /discoverWorkspaceCapabilities/);
  assert.match(helper, /loadCapabilityManifests/);
  assert.match(helper, /searchCapabilityManifests/);
  assert.match(helper, /resolveCanvasWorkspaceId/);
  assert.match(serverPorts, /discoverCapabilities\(req\)/);
  assert.match(serverPorts, /discoverCapabilitiesText/);
  assert.match(tools, /name: "discover_capabilities"/);
  assert.match(agent, /execDiscoverCapabilities/);
});