import type { RowDataPacket } from "mysql2/promise";
import { mysqlRows } from "./mysql";
import { publishRebuildArtifacts } from "./rebuild-assets";

const STAGE_FILES: Record<number, { file: string; title: string }> = {
  1: { file: "01-功能树.md", title: "想法拆解与功能思维导图" },
  2: { file: "02-可点击原型.html", title: "可点击原型（页面流与状态机）" },
  3: { file: "03-设计Token.md", title: "风格参考与设计 Token" },
  4: { file: "04-开发规格.md", title: "开发文档与验收用例" },
  5: { file: "05-代码与程序包.md", title: "AI 重开发（代码与程序包）" },
  6: { file: "06-验收报告.md", title: "验收：行为用例与截图对比" },
  7: { file: "07-适配清单.md", title: "适配小逻（SKILL / 画布 / 结果去向）" },
};

type RebuildTaskRow = RowDataPacket & {
  node_id: string;
  run_id: string;
  status: string;
  output_json: string | null;
  completed_at: string | null;
};

export type RebuildArtifactStage = {
  stage: number;
  title: string;
  file: string | null;
  extraFiles: string[];
  nodeId: string;
  runId: string;
  chars: number;
  completedAt: string | null;
};

export type RebuildArtifactManifest = {
  canvasId: string;
  dir: string;
  stages: RebuildArtifactStage[];
  assets?: Array<{
    id: string;
    name: string;
    uri: string;
    size: number;
    path: string;
  }>;
};

export function rebuildStageFromNode(nodeId: string) {
  const match = nodeId.match(/rebuild_(\d+)_/);
  return match ? Number(match[1]) : 0;
}

function parseJson(value: string | null | undefined): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function extractRebuildText(outputJson: string | null | undefined) {
  let value = parseJson(outputJson);
  if (!value) return String(outputJson ?? "");
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof value === "string") {
      const again = parseJson(value);
      if (again && typeof again === "object") {
        value = again;
        continue;
      }
      return value;
    }
    if (typeof value !== "object" || value === null) return "";
    const record = value as Record<string, unknown>;
    const direct = [
      record.text,
      record.result,
      record.content,
      (record.output as Record<string, unknown> | undefined)?.text,
    ].find((item) => typeof item === "string" && item.trim());
    if (typeof direct === "string") return direct;
    const data = record.data as Record<string, unknown> | undefined;
    const candidates = (
      data?.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }>
    )?.[0];
    const gemini = candidates?.content?.parts
      ?.map((part) => part?.text ?? "")
      .join("");
    if (gemini?.trim()) return gemini;
    const choices = (
      data?.choices as Array<{ message?: { content?: string } }>
    )?.[0];
    const openai = choices?.message?.content;
    if (typeof openai === "string" && openai.trim()) return openai;
    value = record.data ?? record.output;
  }
  return "";
}

export function extractRebuildHtml(text: string) {
  const fences = [...text.matchAll(/```html\s*\n([\s\S]*?)\n```/gi)].map(
    (match) => match[1],
  );
  if (fences.length) {
    return fences.sort((left, right) => right.length - left.length)[0];
  }
  const start = text.search(/<!DOCTYPE html>|<html[\s>]/i);
  const end = text.toLowerCase().lastIndexOf("</html>");
  if (start >= 0 && end >= start) return text.slice(start, end + 7);
  return "";
}

export function extractRebuildJson(text: string) {
  const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/i);
  const candidate = fence ? fence[1] : text;
  const parsed = parseJson(candidate.trim());
  return parsed && typeof parsed === "object" ? parsed : null;
}

/**
 * 第⑤站编程会话落盘文件的回读入口。
 * 编程执行器会把文件全文放进 output.data.files；旧画布没有这个键时返回空数组，
 * 由 extractRebuildCodeFiles 继续走 Markdown 兜底。
 */
export function extractRebuildCodingFiles(
  outputJson: string | null | undefined,
): Array<{ name: string; lang: string; content: string }> {
  let value = parseJson(outputJson);
  if (!value || typeof value !== "object") return [];
  for (let depth = 0; depth < 3; depth += 1) {
    if (!value || typeof value !== "object") return [];
    const record = value as Record<string, unknown>;
    const data = record.data as Record<string, unknown> | undefined;
    const files = data?.files;
    if (Array.isArray(files)) {
      return files
        .filter((file): file is Record<string, unknown> => !!file && typeof file === "object")
        .map((file) => ({
          name: typeof file.path === "string" ? file.path : "",
          lang: typeof file.language === "string" ? file.language : "",
          content: typeof file.content === "string" ? file.content : "",
        }))
        .filter((file) => file.name && file.content);
    }
    value = (record.output ?? record.data) as unknown;
  }
  return [];
}

export function extractRebuildCodeFiles(text: string) {
  const files: Array<{ name: string; lang: string; content: string }> = [];
  const lines = text.split(/\r?\n/);
  let pendingName = "";
  let fenceLang = "";
  let buffer: string[] | null = null;
  for (const line of lines) {
    const heading = line.match(/^###[^\n]*`([^`]+)`/);
    if (heading) {
      pendingName = heading[1].trim();
      buffer = null;
      continue;
    }
    if (line.startsWith("### ") || line.startsWith("## ")) {
      pendingName = "";
    }
    if (line.startsWith("```")) {
      if (buffer === null) {
        fenceLang = line.slice(3).trim();
        buffer = [];
      } else {
        if (
          pendingName &&
          /^[a-zA-Z0-9._/-]+\.[a-zA-Z0-9]+$/.test(pendingName) &&
          buffer.join("\n").trim()
        ) {
          files.push({
            name: pendingName,
            lang: fenceLang,
            content: buffer.join("\n"),
          });
        }
        buffer = null;
        pendingName = "";
      }
      continue;
    }
    if (buffer !== null) buffer.push(line);
  }
  return files;
}

function fenceAfter(text: string, marker: string) {
  const index = text.indexOf(marker);
  if (index < 0) return "";
  const rest = text.slice(index);
  const fences = [
    ...rest.matchAll(/```([\w-]*)[^\n]*\n([\s\S]*?)\n```/g),
  ];
  for (const fence of fences) {
    const lang = (fence[1] ?? "").toLowerCase();
    const body = fence[2].trim();
    if (lang === "text" || !body) continue;
    return body;
  }
  return "";
}

export function extractRebuildSkillPackage(text: string) {
  const skill = fenceAfter(text, "产物一");
  const canvasTemplate = fenceAfter(text, "产物二");
  const resultRouting = fenceAfter(text, "产物三");
  const frontmatterName = skill.match(/^\s*name:\s*([a-zA-Z0-9._-]+)/m)?.[1];
  const titleName = text.match(/建议包结构[\s\S]*?\n([a-zA-Z0-9._-]+)\//)?.[1];
  const packageName = frontmatterName ?? titleName ?? "rebuild-skill";
  return {
    packageName,
    skill: skill || text,
    canvasTemplate,
    resultRouting,
  };
}

export function isCompleteRebuildSkillPackage(pkg: {
  skill: string;
  canvasTemplate: string;
}) {
  return Boolean(
    pkg.skill.startsWith("---") &&
      /^\s*name:/m.test(pkg.skill) &&
      pkg.canvasTemplate.includes("nodes:"),
  );
}

export function rebuildArtifactRoot() {
  const configured = process.env.REBUILD_ARTIFACT_DIR?.trim();
  if (configured) return configured;
  return joinPath(process.cwd(), "..", "..", "七站产物");
}

function joinPath(...parts: string[]) {
  return parts
    .filter(Boolean)
    .map((part, index) =>
      index === 0 ? part.replace(/[\\/]+$/, "") : part.replace(/^[\\/]+|[\\/]+$/g, ""),
    )
    .join("/");
}

/**
 * 七站流水线执行完成后，把每站产物落成可读文件。
 * 只在 Node 本地运行时启用；Workers 没有持久文件系统。
 */
export async function materializeRebuildArtifacts(input: {
  canvasId: string | null;
  graphJson: string;
  workspaceId?: string;
}) {
  if (!input.canvasId) return null;
  if (typeof process === "undefined" || !process.versions?.node) return null;
  const graph = parseJson(input.graphJson) as {
    nodes?: Array<{ parameters?: Record<string, unknown> }>;
  } | null;
  const rebuildNodes =
    graph?.nodes?.filter(
      (node) => node.parameters?.pipelineKind === "rebuild",
    ) ?? [];
  if (!rebuildNodes.length) return null;

  const rows = await mysqlRows<RebuildTaskRow>(
    `SELECT t.node_id, t.run_id, t.status, t.output_json, t.completed_at
       FROM xiaoluo_v2_kernel_tasks t
       JOIN xiaoluo_v2_kernel_runs r ON r.id = t.run_id
      WHERE r.canvas_id = ? AND t.node_id LIKE 'planned_rebuild_%'
        AND t.status = 'succeeded'
      ORDER BY t.completed_at ASC`,
    [input.canvasId],
  );
  const latest = new Map<number, RebuildTaskRow>();
  for (const row of rows) {
    const stage = rebuildStageFromNode(row.node_id);
    if (!stage) continue;
    if (stage === 7) {
      const candidate = extractRebuildSkillPackage(
        extractRebuildText(row.output_json),
      );
      if (!isCompleteRebuildSkillPackage(candidate)) continue;
    }
    const current = latest.get(stage);
    if (!current || String(row.completed_at ?? "") >= String(current.completed_at ?? "")) {
      latest.set(stage, row);
    }
  }
  if (!latest.size) return null;

  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const { mkdir, writeFile, dirname, resolve, join } = { ...fs, ...path };

  const dir = join(rebuildArtifactRoot(), input.canvasId);
  await mkdir(dir, { recursive: true });
  const stages: RebuildArtifactStage[] = [];
  for (const [stageNumber, meta] of Object.entries(STAGE_FILES)) {
    const stage = Number(stageNumber);
    const row = latest.get(stage);
    if (!row) continue;
    const text = extractRebuildText(row.output_json);
    if (!text.trim()) continue;
    const extraFiles: string[] = [];
    let file = meta.file;
    if (stage === 2) {
      const html = extractRebuildHtml(text);
      await writeFile(join(dir, "02-原型说明.md"), text, "utf8");
      extraFiles.push("02-原型说明.md");
      if (html) {
        await writeFile(join(dir, meta.file), html, "utf8");
      } else {
        file = "02-原型说明.md";
      }
    } else {
      await writeFile(join(dir, meta.file), text, "utf8");
    }

    if (stage === 3) {
      const tokens = extractRebuildJson(text);
      if (tokens) {
        await writeFile(
          join(dir, "03-design-tokens.json"),
          `${JSON.stringify(tokens, null, 2)}\n`,
          "utf8",
        );
        extraFiles.push("03-design-tokens.json");
      }
    }

    if (stage === 5) {
      const codingFiles = extractRebuildCodingFiles(row.output_json);
      const codeFiles = codingFiles.length ? codingFiles : extractRebuildCodeFiles(text);
      if (codeFiles.length) {
        const codeDir = join(dir, "05-code");
        await mkdir(codeDir, { recursive: true });
        for (const codeFile of codeFiles) {
          const target = resolve(codeDir, codeFile.name);
          if (!target.startsWith(resolve(codeDir))) continue;
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, `${codeFile.content}\n`, "utf8");
          extraFiles.push(`05-code/${codeFile.name}`);
        }
      }
    }

    if (stage === 7) {
      const skillPackage = extractRebuildSkillPackage(text);
      const packageDir = join(
        dir,
        "07-skill-package",
        /^[a-zA-Z0-9._-]+$/.test(skillPackage.packageName)
          ? skillPackage.packageName
          : "rebuild-skill",
      );
      await mkdir(packageDir, { recursive: true });
      await writeFile(
        join(packageDir, "SKILL.md"),
        `${skillPackage.skill}\n`,
        "utf8",
      );
      extraFiles.push(
        `07-skill-package/${skillPackage.packageName}/SKILL.md`,
      );
      if (skillPackage.canvasTemplate) {
        await writeFile(
          join(packageDir, "canvas.template.yaml"),
          `${skillPackage.canvasTemplate}\n`,
          "utf8",
        );
        extraFiles.push(
          `07-skill-package/${skillPackage.packageName}/canvas.template.yaml`,
        );
      }
      if (skillPackage.resultRouting) {
        await writeFile(
          join(packageDir, "result-routing.yaml"),
          `${skillPackage.resultRouting}\n`,
          "utf8",
        );
        extraFiles.push(
          `07-skill-package/${skillPackage.packageName}/result-routing.yaml`,
        );
      }
    }

    stages.push({
      stage,
      title: meta.title,
      file,
      extraFiles,
      nodeId: row.node_id,
      runId: row.run_id,
      chars: text.length,
      completedAt: row.completed_at,
    });
  }

  const readme = [
    "# 七站重建产物",
    "",
    `画布：${input.canvasId}`,
    "",
    "| 站 | 产物 | 附带文件 | 字符 | 运行 |",
    "| --- | --- | --- | --- | --- |",
    ...stages.map(
      (item) =>
        `| ${item.stage}. ${item.title} | [${item.file}](${item.file}) | ${item.extraFiles.join("<br>") || "—"} | ${item.chars} | \`${item.runId}\` |`,
    ),
    "",
    "由内核执行完成后自动导出；同一站多次执行取最新成功记录。",
    "",
  ].join("\n");
  await writeFile(join(dir, "README.md"), readme, "utf8");
  const manifest: RebuildArtifactManifest = {
    canvasId: input.canvasId,
    dir,
    stages,
  };
  await writeFile(
    join(dir, "manifest.json"),
    `${JSON.stringify(
      { ...manifest, generatedFrom: "kernel_tasks.output_json" },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const assets = input.workspaceId
    ? await publishRebuildArtifacts({
        workspaceId: input.workspaceId,
        canvasId: input.canvasId,
        dir,
      }).catch(() => [])
    : undefined;
  return { ...manifest, assets };
}
