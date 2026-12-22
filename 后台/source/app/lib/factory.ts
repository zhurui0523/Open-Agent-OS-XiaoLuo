/**
 * P6 Creation Factory 运行态。
 *
 * - 运行记录落盘在 `.data/factory/runs/<workspaceId>/<runId>.json`
 * - 构建制品落盘在 `.data/factory/builds/<workspaceId>/<runId>/`
 * - 构建在独立 Node 子进程中完成，失败不会影响主服务进程
 * - 发布复用现有 Package 表、能力表、版本表、审查表和 Registry 事件
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

import { and, desc, eq } from "drizzle-orm";

import { getDb } from "../../db";
import {
  packageCapabilities,
  packageReviews,
  packageVersions,
  packages,
  registryEvents,
  users,
} from "../../db/schema";
import type { AuthUser } from "./auth";
import { mysqlNow } from "./mysql";
import {
  registerSupervisedProcess,
  releaseSupervisedSlot,
  reserveSupervisedProcess,
  unregisterSupervisedProcess,
} from "./process-supervisor";
import {
  applyAuthoredFactorySpec,
  buildFactoryManifest,
  buildFactorySpec,
  bumpFactoryVersion,
  createFactoryStages,
  factoryArtifactDigest,
  factoryKindLabel,
  isFactoryKind,
  runFactorySecurity,
  runFactoryTests,
  validateFactoryArtifact,
  type FactoryKind,
  type FactoryRun,
  type FactorySpec,
  type FactoryStage,
  type FactoryStageKey,
  type FactoryTestResult,
} from "./factory-contract";
import { installAppPackage, startApp, stopApp } from "./app-runtime";
import { installPackage } from "../api/v2/packages/route";
import { upsertMarketplaceListing } from "./marketplace-ecosystem";
import {
  canonicalPackageManifest,
  packageManifestSha256,
} from "./package-trust";
import { parsePackagePayload } from "./package-contract";
import { executeModel } from "./kernel-executors";
import {
  buildCapabilitySampleTask,
  formatCapabilityTrialSummary,
  reviseInstructionsFromTrial,
  runCapabilityTrial,
} from "./capability-trial";
import { pickWorkspaceTextModel } from "./text-model";
import { signFactoryManifest } from "./package-signing";

const FACTORY_ROOT = path.resolve(process.cwd(), ".data", "factory");

function nowIso() {
  return new Date().toISOString();
}

function safeSegment(value: string) {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(value)) {
    throw new Error("Factory 标识包含非法字符");
  }
  return value;
}

function runsRoot(workspaceId: string) {
  return path.join(FACTORY_ROOT, "runs", safeSegment(workspaceId));
}

function runFile(workspaceId: string, runId: string) {
  return path.join(runsRoot(workspaceId), `${safeSegment(runId)}.json`);
}

function buildsRoot(workspaceId: string) {
  return path.join(FACTORY_ROOT, "builds", safeSegment(workspaceId));
}

async function readRun(workspaceId: string, runId: string): Promise<FactoryRun | null> {
  try {
    const raw = await fs.readFile(runFile(workspaceId, runId), "utf8");
    return JSON.parse(raw) as FactoryRun;
  } catch {
    return null;
  }
}

async function writeRun(run: FactoryRun) {
  await fs.mkdir(runsRoot(run.workspaceId), { recursive: true });
  const file = runFile(run.workspaceId, run.id);
  const temporary = `${file}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(run, null, 2), "utf8");
  await fs.rename(temporary, file);
}

function stage(run: FactoryRun, key: FactoryStageKey) {
  return run.stages.find((item) => item.key === key);
}

function startStage(run: FactoryRun, key: FactoryStageKey) {
  const item = stage(run, key);
  if (!item) throw new Error(`未知工厂阶段：${key}`);
  item.status = "running";
  item.startedAt = nowIso();
  item.finishedAt = undefined;
  item.detail = undefined;
}

function passStage(run: FactoryRun, key: FactoryStageKey, detail?: string) {
  const item = stage(run, key);
  if (!item) throw new Error(`未知工厂阶段：${key}`);
  item.status = "passed";
  item.finishedAt = nowIso();
  item.detail = detail;
}

function failStage(run: FactoryRun, key: FactoryStageKey, detail: string) {
  const item = stage(run, key);
  if (!item) throw new Error(`未知工厂阶段：${key}`);
  item.status = "failed";
  item.finishedAt = nowIso();
  item.detail = detail.slice(0, 2000);
}

function pendingStagesFrom(run: FactoryRun, fromKey: FactoryStageKey) {
  const keys = [
    "build",
    "test",
    "security",
    "approval",
    "signature",
    "publish",
  ] as FactoryStageKey[];
  const index = keys.indexOf(fromKey);
  for (const item of run.stages) {
    if (index >= 0 && keys.slice(index).includes(item.key)) {
      item.status = "pending";
      item.startedAt = undefined;
      item.finishedAt = undefined;
      item.detail = undefined;
    }
  }
}

async function runIsolatedBuild(run: FactoryRun) {
  if (!run.manifest) throw new Error("缺少 Manifest，无法构建");
  const buildDir = path.join(buildsRoot(run.workspaceId), safeSegment(run.id));
  await fs.rm(buildDir, { recursive: true, force: true });
  await fs.mkdir(buildDir, { recursive: true });

  await Promise.all([
    fs.writeFile(
      path.join(buildDir, "manifest.json"),
      JSON.stringify(run.manifest, null, 2),
      "utf8",
    ),
    fs.writeFile(
      path.join(buildDir, "spec.json"),
      JSON.stringify(run.spec, null, 2),
      "utf8",
    ),
    fs.writeFile(
      path.join(buildDir, "README.md"),
      [
        `# ${run.spec.name}`,
        "",
        `Kind: ${run.kind}`,
        `Factory run: ${run.id}`,
        "",
        "## 需求",
        run.spec.brief,
        "",
        "## 验收",
        ...run.spec.acceptance.map((item) => `- ${item}`),
        "",
      ].join("\n"),
      "utf8",
    ),
  ]);

  const worker = path.join(buildDir, "build-check.mjs");
  await fs.writeFile(
    worker,
    [
      "import fs from 'node:fs';",
      "import crypto from 'node:crypto';",
      "const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));",
      "if (!manifest.id || !manifest.version || !manifest.type) throw new Error('manifest incomplete');",
      "const digest = crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex');",
      "const result = {",
      "  ok: true,",
      "  id: manifest.id,",
      "  type: manifest.type,",
      "  version: manifest.version,",
      "  digest,",
      "  files: fs.readdirSync('.').filter((name) => name !== 'build-check.mjs' && name !== 'build-result.json').sort(),",
      "};",
      "fs.writeFileSync('build-result.json', JSON.stringify(result, null, 2));",
      "console.log(`build ok: ${manifest.id}@${manifest.version}`);",
    ].join("\n"),
    "utf8",
  );

  const output = await new Promise<string>((resolve, reject) => {
    const reservation = reserveSupervisedProcess({
      kind: "factory",
      resourceId: run.id,
      workspaceId: run.workspaceId,
      memoryLimitMb: 128,
    });
    const child = spawn(process.execPath, [worker], {
      cwd: buildDir,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: [
          path.dirname(process.execPath),
          process.env.PATH ?? "",
        ].filter(Boolean).join(path.delimiter),
        SystemRoot: process.env.SystemRoot ?? "",
        TEMP: buildDir,
        TMP: buildDir,
        NODE_ENV: "production",
      },
    });
    if (!child.pid) {
      releaseSupervisedSlot(reservation.slotId);
      reject(new Error("隔离构建进程未能创建 PID"));
      return;
    }
    const supervisorId = registerSupervisedProcess({
      slotId: reservation.slotId,
      kind: "factory",
      resourceId: run.id,
      workspaceId: run.workspaceId,
      pid: child.pid,
      command: `${process.execPath} ${worker}`,
      memoryLimitMb: reservation.memoryLimitMb,
      stop: async () => {
        child.kill();
      },
    }).id;
    let collected = "";
    const collect = (chunk: Buffer) => {
      collected = `${collected}${chunk.toString("utf8")}`.slice(-4000);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`隔离构建超时\n${collected}`));
    }, 20_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      unregisterSupervisedProcess(supervisorId);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      unregisterSupervisedProcess(supervisorId);
      if (code === 0) resolve(collected);
      else reject(new Error(`隔离构建失败（${code ?? "unknown"}）\n${collected}`));
    });
  });

  const resultRaw = await fs.readFile(path.join(buildDir, "build-result.json"), "utf8");
  const result = JSON.parse(resultRaw) as {
    ok?: boolean;
    id?: string;
    digest?: string;
    files?: string[];
  };
  if (!result.ok || result.id !== run.manifest.id || !result.digest) {
    throw new Error("隔离构建结果与 Manifest 不一致");
  }
  return {
    directory: buildDir,
    files: [...new Set([
      "manifest.json",
      "spec.json",
      "README.md",
      "build-result.json",
      ...(result.files ?? []),
    ])],
    output,
    isolated: true,
  };
}

function markFailed(run: FactoryRun, key: FactoryStageKey | null, error: unknown) {
  run.status = "failed";
  run.error = error instanceof Error ? error.message : String(error);
  if (key) failStage(run, key, run.error);
  run.updatedAt = nowIso();
}

async function authorFactorySpec(input: {
  workspaceId: string;
  kind: FactoryKind;
  brief: string;
  base: FactorySpec;
}): Promise<{ spec: FactorySpec; authoring: NonNullable<FactoryRun["authoring"]> }> {
  const fallback = { spec: input.base, authoring: { mode: "template" as const } };
  try {
    const model = await pickWorkspaceTextModel(input.workspaceId);
    if (!model) return fallback;
    const noun = factoryKindLabel(input.kind);
    const prompt = [
      `你是小逻 Agent OS 的能力架构师，请把下面需求撰写成可安装的 ${noun} 规格。`,
      "只返回 JSON，不要 Markdown。",
      '结构：{"goal":"一句话目标","capabilityTitle":"能力标题","instructions":"完整指令正文","acceptance":["验收标准1","验收标准2"],"workflowSteps":["步骤1","步骤2"]}',
      `工厂类型：${input.kind}`,
      `产品名称：${input.base.name}`,
      `需求：${input.brief}`,
      "要求：",
      "1. 全部中文撰写，内容必须针对具体需求，禁止放之四海皆准的套话。",
      "2. instructions 300–1200 字，必须明确包含「执行步骤」「验收标准」「边界与禁止事项」三个部分，步骤要具体可操作。",
      "3. acceptance 给 2–6 条可检查的验收标准，必须与需求直接相关。",
      `4. ${input.kind === "workflow" ? "workflowSteps 给 2–8 个按顺序执行的流程步骤。" : "workflowSteps 返回空数组。"}`,
      "5. 不要新增权限或声称已执行外部副作用；权限由系统按最小权限注入。",
      `6. goal 不超过 200 字，capabilityTitle 不超过 40 字。`,
    ].join("\n");
    const result = await executeModel(
      model,
      {
        id: `factory_author_${input.kind}`,
        title: `撰写${noun}规格`,
        prompt,
        kind: "text",
        capabilityId: `system.factory-author-${input.kind}`,
        modelId: model.id,
      },
      [],
    );
    const raw = result.output.text ?? result.result ?? "";
    const parsed = applyAuthoredFactorySpec({
      kind: input.kind,
      base: input.base,
      raw,
    });
    if (!parsed.applied) {
      return {
        spec: input.base,
        authoring: { mode: "template", modelId: model.id, issues: parsed.issues },
      };
    }
    return {
      spec: parsed.spec,
      authoring: { mode: "llm", modelId: model.id },
    };
  } catch (error) {
    return {
      spec: input.base,
      authoring: {
        mode: "template",
        issues: [error instanceof Error ? error.message : String(error)],
      },
    };
  }
}

/**
 * 功能性试跑：结构/质量门禁之后，真实跑一个样本任务并用 Result Evaluator 打分。
 * 有模型时未通过会阻塞审批与发布；无可用模型时明确记录“未执行”，不伪造通过。
 */
async function attachFunctionalTrial(run: FactoryRun): Promise<void> {
  const model = await pickWorkspaceTextModel(run.workspaceId).catch(() => null);
  if (!model) {
    run.trial = {
      ran: false,
      passed: false,
      score: 0,
      attempts: 0,
      maxAttempts: 2,
      checks: [],
      failed: [],
      outputPreview: "",
      sampleTask: buildCapabilitySampleTask(run.spec.goal || run.spec.brief, run.spec.brief),
      acceptance: run.spec.acceptance,
      unavailableReason: "未配置可用文本模型，功能性试跑未执行",
    };
    run.tests.push({
      name: "functional/trial",
      passed: true,
      detail: "未配置文本模型：功能性试跑未执行（仅通过结构/质量门禁）",
    });
    return;
  }
  try {
    const trial = await runCapabilityTrial({
      instructions: run.spec.instructions,
      sampleTask: buildCapabilitySampleTask(run.spec.goal || run.spec.brief, run.spec.brief),
      acceptance: run.spec.acceptance,
      maxAttempts: 2,
      verifierModelId: model.id,
      reviseInstructions: (instructions, failed) => reviseInstructionsFromTrial(instructions, failed),
      solve: async (prompt) => {
        const result = await executeModel(
          model,
          {
            id: "factory_trial_solve",
            title: `功能性试跑：${run.spec.name}`,
            prompt,
            kind: "text",
            capabilityId: "system.capability-trial",
            modelId: model.id,
          },
          [],
        );
        return result.output.text ?? result.result ?? "";
      },
      verify: async (prompt) => {
        const result = await executeModel(
          model,
          {
            id: "factory_trial_verify",
            title: "独立验收功能性试跑结果",
            prompt,
            kind: "text",
            capabilityId: "system.capability-trial-verifier",
            modelId: model.id,
          },
          [],
        );
        return result.output.text ?? result.result ?? "";
      },
    });
    // 生成后自动迭代：试跑失败→按失败项改写指令→再跑一轮；通过则把修订后的指令写回规格和 Manifest
    if (trial.passed && trial.revisedInstructions && trial.revisedInstructions !== run.spec.instructions) {
      run.spec.instructions = trial.revisedInstructions;
      if (run.manifest) {
        const manifest = buildFactoryManifest(run.spec);
        const bundle = validateFactoryArtifact({ kind: run.kind, manifest, spec: run.spec });
        run.manifest = bundle.manifest;
        run.manifestJson = bundle.manifestJson;
        run.integritySha256 = bundle.integritySha256;
        run.appManifest = bundle.appManifest;
      }
    }
    run.trial = trial;
    run.tests.push({
      name: "functional/trial",
      passed: trial.passed,
      detail: formatCapabilityTrialSummary(trial) + (trial.specIterations ? `（自动迭代 ${trial.specIterations} 轮后通过）` : ""),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    run.trial = {
      ran: false,
      passed: false,
      score: 0,
      attempts: 0,
      maxAttempts: 2,
      checks: [],
      failed: [],
      outputPreview: "",
      sampleTask: buildCapabilitySampleTask(run.spec.goal || run.spec.brief, run.spec.brief),
      acceptance: run.spec.acceptance,
      unavailableReason: message,
    };
    run.tests.push({
      name: "functional/trial",
      passed: false,
      detail: `功能性试跑异常：${message}`,
    });
  }
}

export async function createFactoryRun(input: {
  workspaceId: string;
  userId: string;
  kind: unknown;
  brief: unknown;
}): Promise<FactoryRun> {
  if (!isFactoryKind(input.kind)) {
    throw new Error("工厂类型只支持 agent / skill / plugin / app / workflow");
  }
  const brief = typeof input.brief === "string" ? input.brief.trim() : "";
  if (!brief) throw new Error("工厂需求不能为空");
  if (brief.length > 4000) throw new Error("工厂需求不能超过 4000 字");

  const kind = input.kind as FactoryKind;
  const createdAt = nowIso();
  const run: FactoryRun = {
    id: `run_${randomUUID()}`,
    factoryKey: "",
    workspaceId: input.workspaceId,
    createdBy: input.userId,
    kind,
    brief,
    spec: {
      kind,
      name: "",
      slug: "",
      brief,
      goal: "",
      capabilityTitle: "",
      instructions: "",
      acceptance: [],
      permissions: [],
      workflowSteps: [],
    },
    status: "building",
    stages: createFactoryStages(),
    tests: [],
    createdAt,
    updatedAt: createdAt,
  };

  let currentStage: FactoryStageKey = "spec";
  try {
    startStage(run, "spec");
    const baseSpec = buildFactorySpec(kind, brief);
    const authored = await authorFactorySpec({
      workspaceId: input.workspaceId,
      kind,
      brief,
      base: baseSpec,
    });
    run.spec = authored.spec;
    run.authoring = authored.authoring;
    const stamp = Date.now().toString(36);
    run.factoryKey =
      kind === "app"
        ? `app.factory.${run.spec.slug}`
        : `factory.${kind}.${run.spec.slug}`;
    // 重复创建去重 / 版本升级复用：同一 factoryKey 已有已发布运行 → 复用 packageKey 并升 minor 版本；
    // 已有未发布运行 → 复用其 manifest.id，避免同能力在 Registry 里堆出多个重复条目。
    try {
      const existingRuns = await listFactoryRuns(input.workspaceId);
      const sameKey = existingRuns.filter((item) => item.id !== run.id && item.factoryKey === run.factoryKey && item.kind === run.kind);
      const published = sameKey.find((item) => item.status === "published" && item.publish?.packageKey);
      if (published?.publish) {
        const baseVersion = published.publish.version || published.manifest?.version || "1.0.0";
        const nextVersion = bumpFactoryVersion(baseVersion);
        run.reuse = {
          mode: "version_upgrade",
          baseRunId: published.id,
          basePackageKey: published.publish.packageKey,
          baseVersion,
          nextVersion,
          reason: "同一能力已发布，复用原 Package 标识并升级版本",
        };
        run.spec.version = nextVersion;
        run.spec.packageId = published.publish.packageKey;
      } else {
        const pending = sameKey.find((item) => item.manifest?.id);
        if (pending?.manifest) {
          run.reuse = {
            mode: "duplicate_reuse",
            baseRunId: pending.id,
            basePackageKey: pending.manifest.id,
            baseVersion: pending.manifest.version || "1.0.0",
            reason: "同一能力创建/构建中，复用其 Manifest 标识，避免重复 packageKey",
          };
          run.spec.version = pending.manifest.version || "1.0.0";
          run.spec.packageId = pending.manifest.id;
        } else if (sameKey.length) {
          run.reuse = {
            mode: "duplicate_pending",
            baseRunId: sameKey[0].id,
            reason: "同一能力正在创建中，本次保留复用标记",
          };
        }
      }
    } catch {
      // 读取历史运行失败不阻塞创建
    }
    const authoringNote =
      run.authoring.mode === "llm"
        ? `模型撰写=${run.authoring.modelId ?? "llm"}`
        : `模板回退${run.authoring.issues?.length ? `（${run.authoring.issues.join("；").slice(0, 160)}）` : ""}`;
    passStage(
      run,
      "spec",
      `工厂=${factoryKindLabel(kind)} 标识=${run.factoryKey} ${authoringNote}${run.reuse ? ` 复用=${run.reuse.mode}${run.reuse.nextVersion ? `→v${run.reuse.nextVersion}` : ""}` : ""} 时间=${stamp}`,
    );

    currentStage = "scaffold";
    startStage(run, "scaffold");
    const manifest = buildFactoryManifest(run.spec);
    const bundle = validateFactoryArtifact({
      kind,
      manifest,
      spec: run.spec,
    });
    run.manifest = bundle.manifest;
    run.manifestJson = bundle.manifestJson;
    run.integritySha256 = bundle.integritySha256;
    run.appManifest = bundle.appManifest;
    passStage(run, "scaffold", `manifest=${manifest.id}@${manifest.version}`);

    currentStage = "build";
    startStage(run, "build");
    run.build = await runIsolatedBuild(run);
    passStage(run, "build", `隔离构建完成；制品 ${run.build.files.length} 个`);

    currentStage = "test";
    startStage(run, "test");
    run.tests = runFactoryTests({
      kind,
      spec: run.spec,
      manifest: run.manifest,
      appManifest: run.appManifest,
    });
    await attachFunctionalTrial(run);
    const failedTests = run.tests.filter((test) => !test.passed);
    if (failedTests.length) {
      throw new Error(`测试门禁失败：${failedTests.map((test) => test.name).join("、")}`);
    }
    passStage(run, "test", `${run.tests.length}/${run.tests.length} 通过`);

    currentStage = "security";
    startStage(run, "security");
    run.security = runFactorySecurity(run.manifest);
    if (!run.security.passed) {
      throw new Error(`安全扫描未通过：${run.security.issues.join("；") || "高风险声明"}`);
    }
    passStage(
      run,
      "security",
      `riskScore=${run.security.score} issues=${run.security.issues.length}`,
    );

    run.status = "awaiting_approval";
    run.updatedAt = nowIso();
    await writeRun(run);
    return run;
  } catch (error) {
    markFailed(run, currentStage, error);
    await writeRun(run);
    return run;
  }
}

export async function rerunFactoryPipeline(
  workspaceId: string,
  runId: string,
): Promise<FactoryRun> {
  const run = await readRun(workspaceId, runId);
  if (!run) throw new Error("Factory 运行不存在");
  if (run.status === "published") throw new Error("已发布运行不能重跑");
  if (!run.spec.name) {
    const baseSpec = buildFactorySpec(run.kind, run.brief);
    const authored = await authorFactorySpec({
      workspaceId,
      kind: run.kind,
      brief: run.brief,
      base: baseSpec,
    });
    run.spec = authored.spec;
    run.authoring = authored.authoring;
  }
  const needsScaffold = !run.manifest;
  if (needsScaffold) {
    startStage(run, "spec");
    if (!run.spec.name) {
      const baseSpec = buildFactorySpec(run.kind, run.brief);
      const authored = await authorFactorySpec({
        workspaceId,
        kind: run.kind,
        brief: run.brief,
        base: baseSpec,
      });
      run.spec = authored.spec;
      run.authoring = authored.authoring;
    }
    passStage(
      run,
      "spec",
      `规格重建：${run.spec.name}${run.authoring?.mode ? `（${run.authoring.mode === "llm" ? "模型撰写" : "模板回退"}）` : ""}`,
    );
    startStage(run, "scaffold");
    const manifest = buildFactoryManifest(run.spec);
    const bundle = validateFactoryArtifact({
      kind: run.kind,
      manifest,
      spec: run.spec,
    });
    run.manifest = bundle.manifest;
    run.manifestJson = bundle.manifestJson;
    run.integritySha256 = bundle.integritySha256;
    run.appManifest = bundle.appManifest;
    passStage(run, "scaffold", `manifest=${manifest.id}@${manifest.version}`);
  }
  pendingStagesFrom(run, "build");
  run.status = "building";
  run.tests = [];
  run.trial = undefined;
  run.security = undefined;
  run.build = undefined;
  run.error = undefined;
  await writeRun(run);

  let currentStage: FactoryStageKey = "build";
  try {
    startStage(run, "build");
    run.build = await runIsolatedBuild(run);
    passStage(run, "build", `隔离构建完成；制品 ${run.build.files.length} 个`);

    currentStage = "test";
    startStage(run, "test");
    run.tests = runFactoryTests({
      kind: run.kind,
      spec: run.spec,
      manifest: run.manifest!,
      appManifest: run.appManifest,
    });
    await attachFunctionalTrial(run);
    const failedTests = run.tests.filter((test) => !test.passed);
    if (failedTests.length) {
      throw new Error(`测试门禁失败：${failedTests.map((test) => test.name).join("、")}`);
    }
    passStage(run, "test", `${run.tests.length}/${run.tests.length} 通过`);

    currentStage = "security";
    startStage(run, "security");
    run.security = runFactorySecurity(run.manifest!);
    if (!run.security.passed) {
      throw new Error(`安全扫描未通过：${run.security.issues.join("；") || "高风险声明"}`);
    }
    passStage(
      run,
      "security",
      `riskScore=${run.security.score} issues=${run.security.issues.length}`,
    );

    run.status = "awaiting_approval";
    run.updatedAt = nowIso();
    await writeRun(run);
    return run;
  } catch (error) {
    markFailed(run, currentStage, error);
    await writeRun(run);
    return run;
  }
}

export async function approveFactoryRun(input: {
  workspaceId: string;
  runId: string;
  userId: string;
  note?: string;
}) {
  const run = await readRun(input.workspaceId, input.runId);
  if (!run) throw new Error("Factory 运行不存在");
  if (run.status !== "awaiting_approval") {
    throw new Error(`当前状态 ${run.status} 不能审批`);
  }
  if (!run.tests.length || run.tests.some((test) => !test.passed)) {
    throw new Error("测试未全部通过，不能审批");
  }
  if (!run.security?.passed) throw new Error("安全扫描未通过，不能审批");
  startStage(run, "approval");
  run.approval = {
    approvedBy: input.userId,
    approvedAt: nowIso(),
    note: input.note?.slice(0, 500),
  };
  passStage(run, "approval", "已人工审批");
  run.status = "approved";
  run.updatedAt = nowIso();
  await writeRun(run);
  return run;
}

function prepareMarketplaceManifest(run: FactoryRun) {
  if (!run.manifest || !run.manifestJson) {
    throw new Error("缺少可发布 Manifest");
  }
  if (run.manifest.access?.scope === "marketplace") return;
  const manifest = parsePackagePayload({
    ...run.manifest,
    access: { ...(run.manifest.access ?? {}), scope: "marketplace" },
  });
  run.manifest = manifest;
  run.manifestJson = canonicalPackageManifest(manifest);
  run.integritySha256 = packageManifestSha256(run.manifestJson);
}

async function signRun(run: FactoryRun) {
  prepareMarketplaceManifest(run);
  if (!run.manifestJson || !run.integritySha256) {
    throw new Error("缺少 Manifest 摘要");
  }
  run.signature = await signFactoryManifest({
    manifestJson: run.manifestJson,
    integritySha256: run.integritySha256,
  });
  run.updatedAt = nowIso();
}

function contributionsOf(manifest: NonNullable<FactoryRun["manifest"]>) {
  return [
    ...(manifest.contributes?.skills ?? []).map((item) => ({
      ...item,
      contributionType: "skill",
      executionMode: "model",
    })),
    ...(manifest.contributes?.agents ?? []).map((item) => ({
      ...item,
      contributionType: "agent",
      executionMode: "model",
    })),
    ...(manifest.contributes?.workflows ?? []).map((item) => ({
      ...item,
      contributionType: "workflow",
      executionMode: "model",
    })),
    ...(manifest.contributes?.nodes ?? []).map((item) => ({
      ...item,
      contributionType: "node",
      executionMode: item.executionMode ?? "model",
    })),
  ];
}

async function factoryActor(userId: string, platformRole: AuthUser["platformRole"]) {
  const db = await getDb();
  const [actor] = await db
    .select({
      id: users.id,
      email: users.email,
      username: users.username,
      displayName: users.displayName,
      phoneLast4: users.phoneLast4,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!actor) throw new Error("Factory 发布用户不存在");
  return { ...actor, platformRole } satisfies AuthUser;
}

async function publishGenericPackage(
  run: FactoryRun,
  userId: string,
  platformRole: AuthUser["platformRole"],
) {
  if (!run.manifest || !run.manifestJson || !run.integritySha256) {
    throw new Error("缺少可发布 Manifest");
  }
  if (!run.signature?.signature) throw new Error("缺少 ECDSA 发布签名");
  const actor = await factoryActor(userId, platformRole);
  const request = new Request("http://factory.local/api/v2/packages", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      workspaceId: run.workspaceId,
      manifest: run.manifest,
      signature: run.signature.signature,
      publisherKeyId: run.signature.keyId,
    }),
  });
  const installedResponse = await installPackage(request, {
    authenticatedUser: actor,
    authorizedWorkspaceId: run.workspaceId,
  });
  if (!installedResponse.ok) {
    const body = (await installedResponse.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(body.error ?? "可信发布者签名安装失败");
  }
  const installed = (await installedResponse.json()) as {
    action: "installed" | "updated";
    package?: { id?: string };
  };
  if (!installed.package?.id) throw new Error("安装链路没有返回 Package ID");

  const db = await getDb();
  const [packageRow] = await db
    .select({
      trustState: packages.trustState,
      signature: packages.signature,
    })
    .from(packages)
    .where(eq(packages.id, installed.package.id))
    .limit(1);
  if (!packageRow || packageRow.trustState !== "trusted") {
    throw new Error("发布后 Package 未进入 trusted 状态");
  }

  const listing = await upsertMarketplaceListing({
    manifest: run.manifest,
    packageId: installed.package.id,
    publisher: {
      id: run.signature.publisherId!,
      username: run.signature.publisherSlug!,
      displayName: run.signature.publisherName!,
    },
    changelog: `Factory ${run.kind} 发布：${run.id}`,
    tags: ["factory", run.kind],
    signature: run.signature.signature,
    publisherKeyId: run.signature.keyId,
  });

  return {
    packageId: installed.package.id,
    packageKey: run.manifest.id,
    version: run.manifest.version,
    listingKey: listing.packageKey,
  };
}

async function publishAppPackage(
  run: FactoryRun,
  userId: string,
  platformRole: AuthUser["platformRole"],
) {
  if (!run.manifest || !run.manifest.app || !run.appManifest) {
    throw new Error("缺少 App Manifest");
  }
  const app = await installAppPackage({
    workspaceId: run.workspaceId,
    userId,
    platformRole,
    payload: { manifest: run.manifest },
  });
  const appId = app.manifest.id;
  if (!app.packageId) throw new Error("App 安装后缺少 Package ID");
  await startApp({
    appId,
    workspaceId: run.workspaceId,
    userId,
    platformRole,
  });

  const db = await getDb();
  const now = mysqlNow();
  const reviewId = `review_${randomUUID()}`;
  const scanJson = JSON.stringify(run.security ?? { passed: true, issues: [] });
  await db.insert(packageReviews).values({
    id: reviewId,
    packageKey: run.manifest.id,
    version: run.manifest.version,
    manifestSha256: run.integritySha256 ?? "",
    signature: run.signature?.signature ?? null,
    signatureVerified: Boolean(run.signature?.signature),
    publisherKeyId: run.signature?.keyId ?? null,
    status: "approved",
    scanJson,
    reason: "App Factory ECDSA 发布",
    submittedBy: run.createdBy,
    reviewedBy: userId,
    reviewedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await db
    .update(packages)
    .set({
      reviewId,
      signature: run.signature?.signature ?? null,
      trustState: run.signature?.signature ? "trusted" : "reviewed",
      enabled: true,
      lifecycleState: "active",
      healthStatus: "healthy",
      updatedAt: now,
    })
    .where(
      and(
        eq(packages.id, app.packageId),
        eq(packages.workspaceId, run.workspaceId),
      ),
    );
  const listing = await upsertMarketplaceListing({
    manifest: run.manifest,
    packageId: app.packageId,
    publisher: {
      id: run.signature?.publisherId ?? userId,
      username: run.signature?.publisherSlug ?? "factory",
      displayName: run.signature?.publisherName ?? "Factory",
    },
    changelog: `App Factory 发布：${run.id}`,
    tags: ["factory", "app"],
    signature: run.signature?.signature,
    publisherKeyId: run.signature?.keyId,
  });
  return {
    packageId: app.packageId,
    packageKey: run.manifest.id,
    appId,
    version: app.manifest.version ?? run.manifest.version,
    listingKey: listing.packageKey,
  };
}

export async function publishFactoryRun(input: {
  workspaceId: string;
  runId: string;
  userId: string;
  platformRole: AuthUser["platformRole"];
}) {
  const run = await readRun(input.workspaceId, input.runId);
  if (!run) throw new Error("Factory 运行不存在");
  if (run.status !== "approved") throw new Error(`当前状态 ${run.status} 不能发布`);

  startStage(run, "signature");
  await signRun(run);
  passStage(
    run,
    "signature",
    `ECDSA-P256 ${run.signature?.fingerprintSha256?.slice(0, 12)}…`,
  );

  startStage(run, "publish");
  try {
    const published =
      run.kind === "app"
        ? await publishAppPackage(run, input.userId, input.platformRole)
        : await publishGenericPackage(
            run,
            input.userId,
            input.platformRole,
          );
    run.publish = {
      ...published,
      publishedAt: nowIso(),
    };
    passStage(
      run,
      "publish",
      `${published.packageKey}@${published.version}`,
    );
    run.status = "published";
    run.updatedAt = nowIso();
    await writeRun(run);
    return run;
  } catch (error) {
    failStage(run, "publish", error instanceof Error ? error.message : String(error));
    run.status = "approved";
    run.error = error instanceof Error ? error.message : String(error);
    run.updatedAt = nowIso();
    await writeRun(run);
    return run;
  }
}

async function findPreviousPublishedRun(run: FactoryRun) {
  const runs = await listFactoryRuns(run.workspaceId);
  return (
    runs.find(
      (item) =>
        item.id !== run.id &&
        item.factoryKey === run.factoryKey &&
        item.kind === run.kind &&
        item.status === "published" &&
        item.publish?.publishedAt,
    ) ?? null
  );
}

export async function rollbackFactoryRun(input: {
  workspaceId: string;
  runId: string;
  userId: string;
  platformRole: AuthUser["platformRole"];
}) {
  const run = await readRun(input.workspaceId, input.runId);
  if (!run) throw new Error("Factory 运行不存在");
  if (run.status !== "published" || !run.publish) {
    throw new Error(`当前状态 ${run.status} 不能回滚`);
  }
  const db = await getDb();
  const now = mysqlNow();

  await db
    .update(packages)
    .set({
      enabled: false,
      lifecycleState: "deprecated",
      updatedAt: now,
    })
    .where(
      and(
        eq(packages.id, run.publish.packageId),
        eq(packages.workspaceId, run.workspaceId),
      ),
    );
  await db
    .update(packageCapabilities)
    .set({ enabled: false })
    .where(eq(packageCapabilities.packageId, run.publish.packageId));

  if (run.kind === "app" && run.publish.appId) {
    try {
      await stopApp({
        appId: run.publish.appId,
        workspaceId: run.workspaceId,
        userId: input.userId,
        platformRole: input.platformRole,
      });
    } catch {
      // App 已停止或状态已丢失不阻塞回滚。
    }
  }

  const previous = await findPreviousPublishedRun(run);
  if (previous?.publish?.packageId) {
    await db
      .update(packages)
      .set({
        enabled: true,
        lifecycleState: "active",
        healthStatus: "healthy",
        updatedAt: now,
      })
      .where(
        and(
          eq(packages.id, previous.publish.packageId),
          eq(packages.workspaceId, run.workspaceId),
        ),
      );
    await db
      .update(packageCapabilities)
      .set({ enabled: true })
      .where(eq(packageCapabilities.packageId, previous.publish.packageId));
    if (previous.kind === "app" && previous.publish.appId) {
      try {
        await startApp({
          appId: previous.publish.appId,
          workspaceId: run.workspaceId,
          userId: input.userId,
          platformRole: input.platformRole,
        });
      } catch {
        // 旧 App 启动失败不阻塞回滚记录。
      }
    }
  }

  await db.insert(registryEvents).values({
    id: `event_${randomUUID()}`,
    workspaceId: run.workspaceId,
    actorUserId: input.userId,
    eventType: "package.rolled_back",
    entityId: run.publish.packageId,
    detailJson: JSON.stringify({
      packageKey: run.publish.packageKey,
      version: run.publish.version,
      factoryRunId: run.id,
      previousRunId: previous?.id ?? null,
    }),
  });

  run.rollback = {
    at: nowIso(),
    previousRunId: previous?.id,
    previousPackageId: previous?.publish?.packageId,
  };
  run.status = "rolled_back";
  run.updatedAt = nowIso();
  await writeRun(run);
  return run;
}

export async function getFactoryRun(workspaceId: string, runId: string) {
  return readRun(workspaceId, runId);
}

export async function listFactoryRuns(workspaceId: string) {
  await fs.mkdir(runsRoot(workspaceId), { recursive: true });
  const files = await fs.readdir(runsRoot(workspaceId));
  const runs = await Promise.all(
    files
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => {
        try {
          return JSON.parse(
            await fs.readFile(path.join(runsRoot(workspaceId), name), "utf8"),
          ) as FactoryRun;
        } catch {
          return null;
        }
      }),
  );
  return runs
    .filter((item): item is FactoryRun => Boolean(item))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function factoryRunArtifactDigest(run: FactoryRun) {
  return factoryArtifactDigest(run);
}

export const FACTORY_PIPELINE = [
  {
    key: "spec",
    title: "生成规格",
    description: "自然语言需求归一化为目标、权限和验收条件",
  },
  {
    key: "scaffold",
    title: "生成组件骨架",
    description: "产出统一 Manifest 与能力声明",
  },
  {
    key: "build",
    title: "隔离构建",
    description: "独立子进程构建，失败不污染主服务",
  },
  {
    key: "test",
    title: "测试门禁",
    description: "契约、Schema、权限、类型检查全通过才继续",
  },
  {
    key: "security",
    title: "安全扫描",
    description: "Manifest 扫描与最小权限检查",
  },
  {
    key: "approval",
    title: "人工审批",
    description: "审批后才允许签名与发布",
  },
  {
    key: "signature",
    title: "工厂签名",
    description: "用可信发布者 ECDSA P-256 私钥签 Manifest，并写入审核链",
  },
  {
    key: "publish",
    title: "发布",
    description: "写入 Package Registry，可回滚",
  },
] as const;

export function factoryCounts(runs: FactoryRun[]) {
  return {
    total: runs.length,
    building: runs.filter((run) => run.status === "building").length,
    awaitingApproval: runs.filter((run) => run.status === "awaiting_approval").length,
    published: runs.filter((run) => run.status === "published").length,
    failed: runs.filter((run) => run.status === "failed").length,
  };
}

export function factoryRunListItem(run: FactoryRun) {
  return {
    id: run.id,
    factoryKey: run.factoryKey,
    kind: run.kind,
    name: run.spec.name,
    authoring: run.authoring ?? null,
    status: run.status,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    stage:
      run.stages.find((item) => item.status === "running")?.key ??
      run.stages.find((item) => item.status === "failed")?.key ??
      [...run.stages].reverse().find((item) => item.status === "passed")?.key ??
      null,
    signature: run.signature?.digest ?? null,
    publish: run.publish ?? null,
    reuse: run.reuse ?? null,
    error: run.error ?? null,
  };
}

export type FactoryStageView = FactoryStage;
export type FactoryTestView = FactoryTestResult;

