import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { KernelUpstreamInput } from "../types";

type Candidate =
  | { kind: "file"; name: string; path: string; sourceNodeId: string }
  | { kind: "embedded"; name: string; content: string; sourceNodeId: string }
  | { kind: "remote"; name: string; url: string; sourceNodeId: string };

export interface StagedArtifact {
  name: string;
  stagedPath: string;
  bytes: number;
  sha256: string;
  sourceNodeId: string;
  source: "file" | "embedded";
}

export interface StagedBundle {
  status: "ready" | "partial" | "needs_input" | "blocked";
  stagingRoot: string;
  items: StagedArtifact[];
  blockers: string[];
  reason: string;
}

function stringField(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function localPathFromUrl(value: string) {
  if (!value.startsWith("file://")) return "";
  try {
    return decodeURIComponent(new URL(value).pathname).replace(/^\/+/, "");
  } catch {
    return "";
  }
}

function candidatesFromOutput(
  output: unknown,
  sourceNodeId: string,
): Candidate[] {
  if (!output || typeof output !== "object") return [];
  const root = output as Record<string, unknown>;
  const result: Candidate[] = [];
  const pushPath = (value: string, name: string) => {
    const local = localPathFromUrl(value);
    if (local) {
      result.push({ kind: "file", path: local, name, sourceNodeId });
    } else if (/^https?:\/\//.test(value)) {
      result.push({ kind: "remote", url: value, name, sourceNodeId });
    } else if (/^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("/")) {
      result.push({ kind: "file", path: value, name, sourceNodeId });
    }
  };
  const assetUrl = stringField(root, "assetUrl");
  if (assetUrl) pushPath(assetUrl, path.basename(assetUrl));
  const data =
    root.data && typeof root.data === "object"
      ? (root.data as Record<string, unknown>)
      : {};
  for (const key of ["path", "filePath", "localPath", "assetPath", "sourcePath", "snapshotRef"]) {
    const value = stringField(data, key);
    if (value) pushPath(value, path.basename(value));
  }
  const files = Array.isArray(data.files) ? data.files : [];
  for (const item of files) {
    if (!item || typeof item !== "object") continue;
    const file = item as Record<string, unknown>;
    const name = stringField(file, "name") || stringField(file, "path");
    const content = stringField(file, "content");
    const filePath = stringField(file, "path");
    if (content) {
      result.push({
        kind: "embedded",
        name: path.basename(name || "artifact.txt"),
        content,
        sourceNodeId,
      });
    } else if (filePath) {
      pushPath(filePath, path.basename(filePath));
    }
  }
  const artifacts = Array.isArray(data.artifacts) ? data.artifacts : [];
  for (const item of artifacts) {
    if (!item || typeof item !== "object") continue;
    const artifact = item as Record<string, unknown>;
    const name =
      stringField(artifact, "name") ||
      path.basename(stringField(artifact, "path"));
    const filePath = stringField(artifact, "path");
    if (filePath) pushPath(filePath, name || "artifact");
  }
  return result;
}

export function collectRebuildStageCandidates(inputs: KernelUpstreamInput[]) {
  return inputs.flatMap((input) =>
    candidatesFromOutput(input.output, input.nodeId),
  );
}

function safeInside(root: string, target: string) {
  const normalizedRoot = path.resolve(root);
  const normalizedTarget = path.resolve(target);
  const relative = path.relative(normalizedRoot, normalizedTarget);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function uniqueName(root: string, desired: string) {
  const base = path.basename(desired || "artifact") || "artifact";
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length) || "artifact";
  for (let index = 0; index < 100; index += 1) {
    const name = index === 0 ? base : `${stem}-${index + 1}${ext}`;
    try {
      await fs.access(path.join(root, name));
    } catch {
      return name;
    }
  }
  return `${stem}-${crypto.randomUUID()}${ext}`;
}

export async function stageRebuildArtifacts(input: {
  workspaceRoot: string;
  canvasId: string;
  runId: string;
  inputs: KernelUpstreamInput[];
}): Promise<StagedBundle> {
  const stagingRoot = path.join(
    input.workspaceRoot,
    "rebuild",
    input.canvasId,
    "staging",
    input.runId,
  );
  await fs.mkdir(stagingRoot, { recursive: true });
  const candidates = collectRebuildStageCandidates(input.inputs);
  const items: StagedArtifact[] = [];
  const blockers: string[] = [];
  for (const candidate of candidates) {
    if (candidate.kind === "remote") {
      blockers.push(`远程资源不自动下载：${candidate.url}`);
      continue;
    }
    let buffer: Buffer;
    if (candidate.kind === "embedded") {
      buffer = Buffer.from(candidate.content, "utf8");
    } else {
      const sourcePath = path.isAbsolute(candidate.path)
        ? candidate.path
        : path.join(input.workspaceRoot, candidate.path);
      if (!safeInside(input.workspaceRoot, sourcePath)) {
        blockers.push(`拒绝暂存工作区外文件：${candidate.path}`);
        continue;
      }
      try {
        buffer = await fs.readFile(sourcePath);
      } catch {
        blockers.push(`暂存源文件不存在：${candidate.path}`);
        continue;
      }
    }
    const name = await uniqueName(stagingRoot, candidate.name);
    const stagedPath = path.join(stagingRoot, name);
    await fs.writeFile(stagedPath, buffer);
    items.push({
      name,
      stagedPath,
      bytes: buffer.byteLength,
      sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
      sourceNodeId: candidate.sourceNodeId,
      source: candidate.kind,
    });
  }
  const status: StagedBundle["status"] = items.length
    ? blockers.length
      ? "partial"
      : "ready"
    : blockers.length
      ? "blocked"
      : "needs_input";
  const reason = items.length
    ? blockers.length
      ? "部分产物已暂存，仍有资源未取得"
      : "产物已暂存，尚未提交最终文件"
    : blockers.length
      ? "没有可暂存的本地产物"
      : "上游没有给出可暂存的真实产物，不能生成空文件冒充";
  return { status, stagingRoot, items, blockers, reason };
}

export function stagedBundleToExecutor(bundle: StagedBundle) {
  const executor = "kernel.rebuild-artifacts-stage";
  return {
    executor,
    result: `暂存 ${bundle.items.length} 个产物：${bundle.status}（${bundle.reason}）`,
    output: {
      type: "text" as const,
      text: JSON.stringify(bundle),
      data: { stagedBundle: bundle },
      executor,
      preview: true,
    },
  };
}
