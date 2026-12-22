#!/usr/bin/env node
/**
 * 把七站重建流水线的内核产物导出为可读文件。
 *
 * 用法：
 *   node --env-file=.env.local scripts/export-rebuild-artifacts.mjs \
 *     --canvas 294762ed-335a-4672-8f40-1c41fbbbd980 \
 *     --out "../七站产物"
 *
 * 数据来源是 kernel_tasks.output_json，不依赖前端结果卡片；
 * 同一站多次执行时取 completed_at 最新的一条 succeeded。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import mysql from "mysql2/promise";

const STAGES = [
  { stage: 1, file: "01-功能树.md", title: "想法拆解与功能思维导图" },
  { stage: 2, file: "02-可点击原型.html", title: "可点击原型（页面流与状态机）" },
  { stage: 3, file: "03-设计Token.md", title: "风格参考与设计 Token" },
  { stage: 4, file: "04-开发规格.md", title: "开发文档与验收用例" },
  { stage: 5, file: "05-代码与程序包.md", title: "AI 重开发（代码与程序包）" },
  { stage: 6, file: "06-验收报告.md", title: "验收：行为用例与截图对比" },
  { stage: 7, file: "07-适配清单.md", title: "适配小逻（SKILL / 画布 / 结果去向）" },
];


function arg(name, fallback = "") {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

function parseJson(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function extractText(outputJson) {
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
    const direct = [value.text, value.result, value.content, value.output?.text];
    const found = direct.find((item) => typeof item === "string" && item.trim());
    if (found) return found;
    const gemini = value.data?.candidates?.[0]?.content?.parts
      ?.map((part) => part?.text ?? "")
      .join("");
    if (gemini?.trim()) return gemini;
    const openai = value.data?.choices?.[0]?.message?.content;
    if (typeof openai === "string" && openai.trim()) return openai;
    value = value.data ?? value.output;
  }
  return "";
}

function extractJsonBlock(text) {
  const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/i);
  const candidate = fence ? fence[1] : text;
  const parsed = parseJson(candidate.trim());
  return parsed && typeof parsed === "object" ? parsed : null;
}

function extractHtml(text) {
  const fences = [...text.matchAll(/```html\s*\n([\s\S]*?)\n```/gi)].map(
    (match) => match[1],
  );
  if (fences.length) return fences.sort((left, right) => right.length - left.length)[0];
  const start = text.search(/<!DOCTYPE html>|<html[\s>]/i);
  const end = text.toLowerCase().lastIndexOf("</html>");
  if (start >= 0 && end >= start) return text.slice(start, end + 7);
  return "";
}

function extractCodeFiles(text) {
  const files = [];
  const lines = text.split(/\r?\n/);
  let pendingName = "";
  let fenceLang = "";
  let buffer = null;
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
          files.push({ name: pendingName, lang: fenceLang, content: buffer.join("\n") });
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


function stageOf(nodeId) {
  const match = nodeId.match(/rebuild_(\d+)_/);
  return match ? Number(match[1]) : 0;
}

async function main() {
  const canvasId = arg("canvas").trim();
  if (!canvasId) throw new Error("--canvas 必填");
  const outDir = resolve(arg("out", join("..", "七站产物")));
  const connection = await mysql.createConnection({
    host: requireEnv("DB_HOST"),
    port: Number(process.env.DB_PORT || 3306),
    user: requireEnv("DB_USER"),
    password: requireEnv("DB_PASSWORD"),
    database: requireEnv("DB_NAME"),
    ssl: process.env.DB_SSL_MODE === "disabled" ? undefined : { rejectUnauthorized: true },
  });

  const [rows] = await connection.execute(
    `SELECT t.node_id, t.run_id, t.status, t.output_json, t.completed_at
       FROM xiaoluo_v2_kernel_tasks t
       JOIN xiaoluo_v2_kernel_runs r ON r.id = t.run_id
      WHERE r.canvas_id = ? AND t.node_id LIKE 'planned_rebuild_%'
        AND t.status = 'succeeded'
      ORDER BY t.completed_at ASC`,
    [canvasId],
  );
  await connection.end();

  const latest = new Map();
  for (const row of rows) {
    const stage = stageOf(row.node_id);
    if (!stage) continue;
    const current = latest.get(stage);
    const stamp = String(row.completed_at ?? "");
    if (!current || stamp >= String(current.completed_at ?? "")) {
      latest.set(stage, row);
    }
  }
  if (latest.size === 0) throw new Error(`画布 ${canvasId} 没有成功的七站任务`);

  await mkdir(outDir, { recursive: true });
  const manifest = [];
  for (const item of STAGES) {
    const row = latest.get(item.stage);
    if (!row) {
      manifest.push({ ...item, status: "missing", chars: 0, file: null });
      continue;
    }
    const text = extractText(row.output_json);
    if (!text.trim()) throw new Error(`第${item.stage}站 output_json 无法提取文本`);
    const extraFiles = [];
    if (item.stage === 2) {
      await writeFile(join(outDir, "02-原型说明.md"), text, "utf8");
      const html = extractHtml(text);
      if (html) {
        await writeFile(join(outDir, item.file), html, "utf8");
        extraFiles.push("02-原型说明.md");
      } else {
        await writeFile(join(outDir, item.file), text, "utf8");
      }
    } else {
      await writeFile(join(outDir, item.file), text, "utf8");
    }

    if (item.stage === 3) {
      const tokens = extractJsonBlock(text);
      if (tokens) {
        await writeFile(
          join(outDir, "03-design-tokens.json"),
          `${JSON.stringify(tokens, null, 2)}\n`,
          "utf8",
        );
        extraFiles.push("03-design-tokens.json");
      }
    }
    if (item.stage === 5) {
      const codeFiles = extractCodeFiles(text);
      if (codeFiles.length) {
        const codeDir = join(outDir, "05-code");
        await mkdir(codeDir, { recursive: true });
        for (const file of codeFiles) {
          const target = resolve(codeDir, file.name);
          if (!target.startsWith(resolve(codeDir))) continue;
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, `${file.content}\n`, "utf8");
          extraFiles.push(`05-code/${file.name}`);
        }
      }
    }
    manifest.push({
      stage: item.stage,
      title: item.title,
      file: item.file,
      extraFiles,
      nodeId: row.node_id,
      runId: row.run_id,
      status: row.status,
      chars: text.length,
      completedAt: row.completed_at,
    });
  }

  const index = [
    "# 七站重建产物",
    "",
    `画布：${canvasId}`,
    "",
    "| 站 | 产物 | 附带文件 | 字符 | 运行 |",
    "| --- | --- | --- | --- | --- |",
    ...manifest.map((item) =>
      item.file
        ? `| ${item.stage}. ${item.title} | [${item.file}](${item.file}) | ${(item.extraFiles ?? []).join("<br>") || "—"} | ${item.chars} | \`${item.runId}\` |`
        : `| ${item.stage}. ${item.title} | 缺失 | — | 0 | — |`,
    ),
    "",
    "由 `scripts/export-rebuild-artifacts.mjs` 从 `kernel_tasks.output_json` 导出；同一站多次执行取最新成功记录。",
    "",
  ].join("\n");
  await writeFile(join(outDir, "README.md"), index, "utf8");
  await writeFile(
    join(outDir, "manifest.json"),
    `${JSON.stringify({ canvasId, generatedFrom: "kernel_tasks.output_json", stages: manifest }, null, 2)}\n`,
    "utf8",
  );

  console.log(`导出目录：${outDir}`);
  for (const item of manifest) {
    console.log(
      `${item.file ? "✓" : "✗"} ${item.stage}. ${item.title} ${item.chars} 字符 ${item.runId ?? ""}`,
    );
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
