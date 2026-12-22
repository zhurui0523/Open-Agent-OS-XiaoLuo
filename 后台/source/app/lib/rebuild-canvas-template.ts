import type { CanvasEdge, CanvasNode } from "../types";
import { mysqlExecute } from "./mysql";
import { replaceCanvasGraph } from "./workspace-store";

const NODE_LABELS: Record<string, string> = {
  invoke: "解析请求",
  preflight: "预检绑定",
  acquire: "获取输入",
  edit: "编辑会话",
  stage: "暂存产物",
  route: "解析结果去向",
  deliver: "交付结果",
  collect: "汇总结果",
  publish: "发布结果",
};

type TemplateNode = {
  id: string;
  capability: string;
  inputs: string[];
  outputs: string[];
};

type TemplateEdge = {
  source: string;
  sourcePort: string;
  target: string;
  targetPort: string;
};

function bracketList(value: string) {
  const match = value.match(/\[([^\]]*)\]/);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseRebuildCanvasTemplate(yaml: string) {
  const nodes: TemplateNode[] = [];
  const edges: TemplateEdge[] = [];
  let section = "";
  for (const line of yaml.split(/\r?\n/)) {
    if (/^nodes:\s*$/.test(line)) {
      section = "nodes";
      continue;
    }
    if (/^edges:\s*$/.test(line)) {
      section = "edges";
      continue;
    }
    if (/^[A-Za-z]/.test(line)) {
      section = "";
      continue;
    }
    if (section === "nodes") {
      const id = line.match(/^\s*-\s*id:\s*([a-zA-Z0-9_-]+)/);
      if (id) {
        nodes.push({ id: id[1], capability: "", inputs: [], outputs: [] });
        continue;
      }
      const capability = line.match(/^\s*capability:\s*([a-zA-Z0-9._-]+)/);
      const inputs = line.match(/^\s*inputs:\s*(\[[^\]]*\])/);
      const outputs = line.match(/^\s*outputs:\s*(\[[^\]]*\])/);
      const current = nodes[nodes.length - 1];
      if (!current) continue;
      if (capability) current.capability = capability[1];
      if (inputs) current.inputs = bracketList(inputs[1]);
      if (outputs) current.outputs = bracketList(outputs[1]);
    } else if (section === "edges") {
      const edge = line.match(
        /^\s*-\s*\{\s*from:\s*([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+),\s*to:\s*([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)\s*\}/,
      );
      if (edge) {
        edges.push({
          source: edge[1],
          sourcePort: edge[2],
          target: edge[3],
          targetPort: edge[4],
        });
      }
    }
  }
  return { nodes, edges };
}

export function buildRebuildTemplateNodes(input: {
  canvasId: string;
  nodes: TemplateNode[];
  skillCapabilityId?: string;
  stepCapabilityIds?: Record<string, string>;
  defaultModelId?: string;
  resultRoutingYaml?: string;
}) {
  const columns = 4;
  return input.nodes.map((node, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const label = NODE_LABELS[node.id] ?? node.id;
    const isSkillNode = node.capability.startsWith("skill.");
    const isPublishNode = node.capability === "canvas.publish";
    const isRouteNode = node.capability === "results.resolveDestination";
    const isStageNode = node.capability === "artifacts.stage";
    const isBuiltinNode = isPublishNode || isRouteNode || isStageNode;
    const stepCapabilityId = isSkillNode
      ? input.stepCapabilityIds?.[node.id] ?? ""
      : "";
    const boundSkill = isSkillNode && Boolean(stepCapabilityId || input.skillCapabilityId);
    const payload: CanvasNode = {
      id: `tpl_${input.canvasId.slice(0, 8)}_${node.id}`,
      title: `${label}${boundSkill || isBuiltinNode ? "" : "（待绑定）"}`,
      prompt: [
        `第⑦站适配模板节点：${node.id}`,
        `能力：${node.capability || "未声明"}`,
        `输入：${node.inputs.join("、") || "无"}`,
        `输出：${node.outputs.join("、") || "无"}`,
        stepCapabilityId
          ? "当前绑定：本步骤独立能力，只执行这一步。"
          : boundSkill
            ? "当前绑定：第⑦站生成的 Skill 包能力。"
            : isPublishNode
              ? "当前绑定：画布结果发布内置能力，运行时把上游结果发布到画布。"
              : isRouteNode
                ? "当前绑定：结果去向解析内置能力，按 result-routing.yaml 输出去向计划，不写文件。"
                : isStageNode
                  ? "当前绑定：产物暂存内置能力，只写 staging 目录并计算大小与 SHA-256，不提交最终文件。"
                  : "当前绑定：未绑定，需要在能力库选择实现。",
      ].join("\n"),
      kind: "text",
      role: isPublishNode ? "result" : "execution",
      status: "draft",
      capabilityId: stepCapabilityId || (boundSkill ? input.skillCapabilityId ?? "" : ""),
      modelId: isBuiltinNode ? "" : input.defaultModelId ?? "",
      x: 80 + column * 280,
      y: 80 + row * 240,
      createdAt: Date.now() + index,
      progress: 0,
      result: "",
      parameters: {
        pipelineKind: "skill-template",
        templateNodeId: node.id,
        capability: node.capability,
        inputs: node.inputs,
        outputs: node.outputs,
        binding: stepCapabilityId
          ? "skill-step"
          : boundSkill
            ? "skill-package"
            : isPublishNode
              ? "builtin-result"
              : isRouteNode
                ? "builtin-routing"
                : isStageNode
                  ? "builtin-stage"
                  : "unbound",
        ...(isPublishNode ? { nodeRole: "result", resultSlot: true } : {}),
        ...(isRouteNode
          ? {
              builtin: "rebuild.result-routing",
              routingPolicyYaml: input.resultRoutingYaml ?? "",
            }
          : {}),
        ...(isStageNode ? { builtin: "rebuild.artifacts-stage" } : {}),
      },
    };
    return payload;
  });
}

export async function createCanvasFromRebuildTemplate(input: {
  userId: string;
  projectId: string;
  title: string;
  yaml: string;
  skillCapabilityId?: string;
  stepCapabilityIds?: Record<string, string>;
  defaultModelId?: string;
  resultRoutingYaml?: string;
}) {
  const template = parseRebuildCanvasTemplate(input.yaml);
  if (!template.nodes.length) throw new Error("第⑦站模板没有可导入的节点");
  const canvasId = crypto.randomUUID();
  await mysqlExecute(
    `INSERT INTO xiaoluo_v2_canvases
      (id, project_id, title, viewport_json, created_by)
     VALUES (?, ?, ?, ?, ?)`,
    [
      canvasId,
      input.projectId,
      input.title.slice(0, 180),
      JSON.stringify({ x: 0, y: 0, zoom: 100 }),
      input.userId,
    ],
  );
  const nodes = buildRebuildTemplateNodes({
    canvasId,
    nodes: template.nodes,
    skillCapabilityId: input.skillCapabilityId,
    stepCapabilityIds: input.stepCapabilityIds,
    defaultModelId: input.defaultModelId,
    resultRoutingYaml: input.resultRoutingYaml,
  });
  const nodeId = new Map(
    template.nodes.map((node, index) => [node.id, nodes[index].id]),
  );
  const edges: CanvasEdge[] = template.edges.flatMap((edge) => {
    const source = nodeId.get(edge.source);
    const target = nodeId.get(edge.target);
    if (!source || !target) return [];
    return [
      {
        id: `edge_${source}_${edge.sourcePort}_${target}_${edge.targetPort}`,
        source,
        target,
        sourcePort: edge.sourcePort,
        targetPort: edge.targetPort,
        dataType: "text" as const,
      },
    ];
  });
  const revision = await replaceCanvasGraph({
    canvasId,
    revision: 1,
    arrangeMode: "free",
    viewport: { x: 0, y: 0, zoom: 100 },
    groups: [],
    nodes,
    edges,
  });
  return {
    canvasId,
    title: input.title,
    revision: revision ?? 1,
    nodes: nodes.length,
    edges: edges.length,
    defaultModelId: input.defaultModelId ?? "",
    unbound: template.nodes
      .filter((node) => {
        const recognized =
          node.capability.startsWith("skill.") ||
          node.capability.startsWith("resources.") ||
          node.capability.startsWith("artifacts.") ||
          node.capability.startsWith("results.") ||
          node.capability.startsWith("desktop.") ||
          node.capability.startsWith("clipboard.") ||
          node.capability.startsWith("canvas.");
        if (!recognized) return false;
        if (node.capability === "canvas.publish") return false;
        if (node.capability === "results.resolveDestination") return false;
        if (node.capability === "artifacts.stage") return false;
        if (node.capability.startsWith("skill.") && input.skillCapabilityId) return false;
        return true;
      })
      .map((node) => node.capability),
  };
}
