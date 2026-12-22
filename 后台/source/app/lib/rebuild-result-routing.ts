import type { KernelUpstreamInput } from "../types";

export type RebuildDestinationMode = "host_default" | "overwrite" | "save_as";

export interface RebuildRoutingPlan {
  status: "ready" | "needs_input" | "blocked";
  mode: RebuildDestinationMode;
  acceptedModes: RebuildDestinationMode[];
  outputs: string[];
  hostPolicyStatus: string;
  allowStaging: boolean;
  allowFileCommit: boolean;
  blockers: string[];
  reason: string;
}

function sectionBlock(yaml: string, section: string) {
  const header = new RegExp(`^(\\s*)${section}:\\s*$`, "m").exec(yaml);
  if (!header) return "";
  const indent = header[1].length;
  const rest = yaml.slice(header.index + header[0].length);
  const next = rest.search(
    new RegExp(`^\\s{0,${indent}}\\S[^\\n]*:\\s*$`, "m"),
  );
  return rest.slice(0, next < 0 ? rest.length : next);
}

function valueInBlock(block: string, key: string) {
  const match = block.match(new RegExp(`^\\s*${key}:\\s*([^\\n#]+)`, "m"));
  return match?.[1]?.trim() ?? "";
}

function boolValue(value: string, fallback: boolean) {
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  return fallback;
}

function bracketList(value: string) {
  const match = value.match(/\[([^\]]*)\]/);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function intentText(inputs: KernelUpstreamInput[]) {
  const texts: string[] = [];
  for (const input of inputs) {
    const output = input.output;
    if (typeof output === "string") {
      texts.push(output);
      continue;
    }
    if (output && typeof output === "object") {
      const record = output as Record<string, unknown>;
      if (typeof record.text === "string") texts.push(record.text);
      if (typeof record.result === "string") texts.push(record.result);
    }
  }
  return texts.join("\n");
}

export function resolveRebuildDestinationMode(
  text: string,
  defaultMode: RebuildDestinationMode,
): RebuildDestinationMode {
  try {
    const parsed = JSON.parse(text) as {
      mode?: unknown;
      destination?: { mode?: unknown };
    };
    const mode = parsed.destination?.mode ?? parsed.mode;
    if (mode === "host_default" || mode === "overwrite" || mode === "save_as") {
      return mode;
    }
  } catch {
    /* 上游不是 JSON，继续按文本判断 */
  }
  if (/"mode"\s*:\s*"overwrite"/.test(text) || /覆盖/.test(text)) {
    return "overwrite";
  }
  if (/"mode"\s*:\s*"save_as"/.test(text) || /另存/.test(text)) {
    return "save_as";
  }
  if (/"mode"\s*:\s*"host_default"/.test(text) || /默认位置/.test(text)) {
    return "host_default";
  }
  return defaultMode;
}

export function resolveRebuildResultDestination(input: {
  policyYaml: string;
  inputs: KernelUpstreamInput[];
}): RebuildRoutingPlan {
  const yaml = input.policyYaml;
  const hostPolicy = sectionBlock(yaml, "hostPolicy");
  const unavailable = sectionBlock(hostPolicy, "onUnavailable");
  const intent = sectionBlock(yaml, "intent");
  const outputs = sectionBlock(yaml, "outputs");
  const hostPolicyStatus =
    valueInBlock(hostPolicy, "status") || "unbound";
  const allowStaging = boolValue(valueInBlock(unavailable, "allowStaging"), true);
  const allowFileCommit = boolValue(
    valueInBlock(unavailable, "allowFileCommit"),
    false,
  );
  const accepted = (bracketList(valueInBlock(intent, "acceptedModes")) ||
    []) as RebuildDestinationMode[];
  const acceptedModes: RebuildDestinationMode[] = accepted.length
    ? accepted
    : ["host_default", "overwrite", "save_as"];
  const defaultMode = (valueInBlock(intent, "defaultMode") ||
    "host_default") as RebuildDestinationMode;
  const outputKinds = [...outputs.matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)].map(
    (match) => match[1],
  );
  const text = intentText(input.inputs);
  const mode = resolveRebuildDestinationMode(text, defaultMode);
  const base = {
    mode,
    acceptedModes,
    outputs: outputKinds,
    hostPolicyStatus,
    allowStaging,
    allowFileCommit,
  };

  if (!acceptedModes.includes(mode)) {
    return {
      ...base,
      status: "needs_input",
      allowFileCommit: false,
      blockers: [`请求的保存方式 ${mode} 不在宿主可接受范围`],
      reason: "保存方式与 result-routing.yaml 不匹配，需要用户确认",
    };
  }
  if (hostPolicyStatus !== "bound") {
    return {
      ...base,
      status: "blocked",
      allowFileCommit: false,
      blockers: ["宿主未绑定结果去向规则（results.resolveDestination）"],
      reason: "可继续暂存预览，但不能提交最终文件",
    };
  }
  if (mode === "host_default") {
    return {
      ...base,
      status: "needs_input",
      allowFileCommit: false,
      blockers: ["宿主默认目标尚未解析"],
      reason: "host_default 需要宿主给出目标位置后才能提交",
    };
  }
  return {
    ...base,
    status: "ready",
    allowFileCommit: true,
    blockers: [],
    reason: "目标引用已具备，可交给后续提交步骤",
  };
}
