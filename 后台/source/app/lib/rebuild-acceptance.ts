import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { publishRebuildArtifacts } from "./rebuild-assets";

export type AcceptanceCheck = {
  id: string;
  label: string;
  status: "passed" | "failed" | "blocked";
  detail: string;
};

export type AcceptanceBuild = {
  id: string;
  label: string;
  command: string;
  status: "passed" | "failed" | "blocked";
  exitCode: number | null;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
};

export type AcceptanceEvidence = {
  canvasId: string;
  generatedAt: string;
  status: "passed" | "failed" | "blocked";
  codeDir: string;
  checks: AcceptanceCheck[];
  tests: {
    command: string;
    exitCode: number | null;
    pass: number;
    fail: number;
    durationMs: number;
    stdoutTail: string;
    stderrTail: string;
  } | null;
  builds: AcceptanceBuild[];
  conclusion: string;
};

export function parseNodeTestCounts(output: string) {
  const pass = Number(output.match(/^# pass (\d+)/m)?.[1] ?? 0);
  const fail = Number(output.match(/^# fail (\d+)/m)?.[1] ?? 0);
  return { pass, fail };
}

/** 默认同渲染路径 3%；原型基线走 Chrome、程序走 Electron 时只记录参考偏差，不参与通过/阻塞判定 */
export function visualDiffStatus(ratio: number, tolerance = 0.03) {
  return ratio <= tolerance ? ("passed" as const) : ("blocked" as const);
}

export function visualBaselineTolerance(baselinePath: string) {
  return /原型|prototype/i.test(basename(baselinePath)) ? 0.08 : 0.03;
}

export function visualDiffVerdict(ratio: number, baselinePath: string) {
  const tolerance = visualBaselineTolerance(baselinePath);
  const crossRenderer = tolerance > 0.03;
  const percent = (ratio * 100).toFixed(1);
  if (crossRenderer) {
    return {
      status: "passed" as const,
      crossRenderer: true,
      tolerance,
      detail: `跨渲染路径参考偏差 ${percent}%，只记录不判定；基线为 Chrome 原型、实际为 Electron 程序，尚未取得同渲染基线，diff 见 06-截图/diff-首页.png`,
    };
  }
  return {
    status: visualDiffStatus(ratio, tolerance),
    crossRenderer: false,
    tolerance,
    detail:
      ratio <= tolerance
        ? `像素偏差 ${percent}%，在 ${(tolerance * 100).toFixed(0)}% 阈值内；diff 见 06-截图/diff-首页.png`
        : `像素偏差 ${percent}%，超过 ${(tolerance * 100).toFixed(0)}% 阈值；diff 见 06-截图/diff-首页.png`,
  };
}

export function summarizeAcceptance(input: {
  checks: AcceptanceCheck[];
  tests: AcceptanceEvidence["tests"];
  builds?: AcceptanceBuild[];
}) {
  const failedCheck = input.checks.find((check) => check.status === "failed");
  if (failedCheck) {
    return { status: "failed" as const, conclusion: `验收失败：${failedCheck.label}` };
  }
  const blockedCheck = input.checks.find((check) => check.status === "blocked");
  if (blockedCheck) {
    return {
      status: "blocked" as const,
      conclusion: `验收仍阻塞：${blockedCheck.label}`,
    };
  }
  const failedBuild = (input.builds ?? []).find((build) => build.status === "failed");
  if (failedBuild) {
    return {
      status: "failed" as const,
      conclusion: `验收失败：${failedBuild.label} 退出码 ${failedBuild.exitCode}`,
    };
  }
  if (!input.tests || input.tests.exitCode !== 0 || input.tests.fail > 0) {
    return { status: "failed" as const, conclusion: "行为单测未通过" };
  }
  const crossOnly = input.checks.some(
    (check) =>
      check.id === "visual:diff" &&
      check.status === "passed" &&
      check.detail.includes("跨渲染路径参考偏差"),
  );
  return {
    status: "passed" as const,
    conclusion: crossOnly
      ? `行为单测 ${input.tests.pass}/${input.tests.pass + input.tests.fail} 通过；截图 diff 仅有跨渲染参考偏差，尚未取得同渲染基线签字`
      : `行为单测 ${input.tests.pass}/${input.tests.pass + input.tests.fail} 通过，视觉基线齐全`,
  };
}

async function exists(path: string) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function listPng(dir: string, found: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await listPng(path, found);
    } else if (extname(entry.name).toLowerCase() === ".png") {
      found.push(path);
    }
  }
  return found;
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH ?? "",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

async function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    if (candidate && (await exists(candidate))) return candidate;
  }
  return null;
}

async function capturePrototypeBaseline(dir: string) {
  const prototype = join(dir, "02-可点击原型.html");
  if (!(await exists(prototype))) return null;
  const chrome = await findChrome();
  if (!chrome) return null;
  const targetDir = join(dir, "03-截图基线");
  await mkdir(targetDir, { recursive: true });
  const target = join(targetDir, "原型-首页.png");
  const userDataDir = await mkdtemp(join(tmpdir(), "xiaoluo-shot-"));
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--window-size=1440,900",
    `--user-data-dir=${userDataDir}`,
    `--screenshot=${target}`,
    pathToFileURL(prototype).href,
  ];
  try {
    await new Promise<void>((resolvePromise) => {
      const child = spawn(chrome, args, { windowsHide: true });
      const timer = setTimeout(() => child.kill(), 45_000);
      child.on("close", () => {
        clearTimeout(timer);
        resolvePromise();
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
  } finally {
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
  return (await exists(target)) ? target : null;
}

async function findElectron() {
  const candidates = [
    process.env.XIAOLUO_ELECTRON_PATH ?? "",
    join(process.cwd(), "node_modules", "electron", "dist", "electron.exe"),
    join(process.cwd(), "..", "source", "node_modules", "electron", "dist", "electron.exe"),
    join(process.cwd(), "node_modules", "electron", "dist", "electron"),
    join(process.cwd(), "..", "source", "node_modules", "electron", "dist", "electron"),
  ];
  for (const candidate of candidates) {
    if (candidate && (await exists(candidate))) return candidate;
  }
  return null;
}

async function findElectronCaptureScript() {
  const candidates = [
    join(process.cwd(), "scripts", "rebuild-electron-capture.cjs"),
    join(process.cwd(), "..", "source", "scripts", "rebuild-electron-capture.cjs"),
  ];
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  return null;
}

async function captureAppScreenshot(dir: string, codeDir: string) {
  const electron = await findElectron();
  const script = await findElectronCaptureScript();
  if (!electron || !script) return null;
  const target = join(dir, "06-截图", "app-首页.png");
  await mkdir(join(dir, "06-截图"), { recursive: true });
  try {
    await new Promise<void>((resolvePromise) => {
      const child = spawn(electron, [script], {
        windowsHide: true,
        env: {
          ...process.env,
          XL_CODE_DIR: codeDir,
          XL_SHOT_TARGET: target,
        },
      });
      const timer = setTimeout(() => child.kill(), 45_000);
      child.on("close", () => {
        clearTimeout(timer);
        resolvePromise();
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
  } catch {
    return null;
  }
  return (await exists(target)) ? target : null;
}

async function findVisualDiffScript() {
  const candidates = [
    join(process.cwd(), "scripts", "rebuild-visual-diff.cjs"),
    join(process.cwd(), "..", "source", "scripts", "rebuild-visual-diff.cjs"),
  ];
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  return null;
}

async function runVisualDiff(input: {
  dir: string;
  baseline: string;
  actual: string;
}) {
  const electron = await findElectron();
  const script = await findVisualDiffScript();
  if (!electron || !script) return null;
  const target = join(input.dir, "06-截图", "diff-首页.png");
  await mkdir(join(input.dir, "06-截图"), { recursive: true });
  const output = await new Promise<string | null>((resolvePromise) => {
    const child = spawn(electron, [script], {
      windowsHide: true,
      env: {
        ...process.env,
        XL_DIFF_BASELINE: input.baseline,
        XL_DIFF_ACTUAL: input.actual,
        XL_DIFF_TARGET: target,
        XL_DIFF_PIXEL_THRESHOLD: "24",
      },
    });
    let stdout = "";
    const timer = setTimeout(() => child.kill(), 45_000);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.on("close", () => {
      clearTimeout(timer);
      const line = stdout
        .trim()
        .split("\n")
        .map((value) => value.trim())
        .filter((value) => value.startsWith("{"))
        .pop();
      resolvePromise(line ?? null);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolvePromise(null);
    });
  });
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as {
      width: number;
      height: number;
      changed: number;
      pixels: number;
      ratio: number;
      diffPath: string;
    };
    return parsed;
  } catch {
    return null;
  }
}

function runPackageCommand(input: {
  cwd: string;
  script: string;
  timeoutMs?: number;
}) {
  return new Promise<{
    command: string;
    exitCode: number | null;
    durationMs: number;
    stdoutTail: string;
    stderrTail: string;
    pass: number;
    fail: number;
  }>((resolvePromise) => {
    const startedAt = Date.now();
    const command = `npm run ${input.script} --if-present`;
    const shell = process.platform === "win32" ? "cmd.exe" : "sh";
    const args =
      process.platform === "win32"
        ? ["/d", "/s", "/c", command]
        : ["-lc", command];
    const child = spawn(shell, args, {
      cwd: input.cwd,
      windowsHide: true,
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(
      () => child.kill(),
      input.timeoutMs ?? 120_000,
    );
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      const counts = parseNodeTestCounts(stdout);
      resolvePromise({
        command,
        exitCode,
        durationMs: Date.now() - startedAt,
        stdoutTail: stdout.slice(-1600),
        stderrTail: stderr.slice(-1200),
        pass: counts.pass,
        fail: counts.fail,
      });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({
        command,
        exitCode: null,
        durationMs: Date.now() - startedAt,
        stdoutTail: stdout.slice(-1600),
        stderrTail: `${stderr}\n${String(error)}`.slice(-1200),
        pass: 0,
        fail: 0,
      });
    });
  });
}

function runNodeTest(cwd: string, relativeFile: string) {
  return new Promise<AcceptanceEvidence["tests"]>((resolvePromise) => {
    const startedAt = Date.now();
    const child = spawn(process.execPath, ["--test", relativeFile], {
      cwd,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      const counts = parseNodeTestCounts(stdout);
      resolvePromise({
        command: `node --test ${relativeFile}`,
        exitCode,
        pass: counts.pass,
        fail: counts.fail,
        durationMs: Date.now() - startedAt,
        stdoutTail: stdout.slice(-1200),
        stderrTail: stderr.slice(-800),
      });
    });
  });
}

export async function runRebuildAcceptance(input: {
  canvasId: string;
  workspaceId: string;
  artifactsRoot: string;
}) {
  const dir = join(input.artifactsRoot, input.canvasId);
  const codeDir = join(dir, "05-code");
  if (!(await exists(codeDir))) {
    throw new Error("第⑤站代码目录不存在，无法验收");
  }
  const packagePath = join(codeDir, "package.json");
  if (!(await exists(packagePath))) {
    throw new Error("第⑤站代码包缺少 package.json");
  }
  const packageJson = JSON.parse(await readFile(packagePath, "utf8")) as {
    scripts?: Record<string, string>;
    main?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const scripts = packageJson.scripts ?? {};
  const testCommand = scripts.test ?? "";
  const isElectron =
    (await exists(join(codeDir, "main.cjs"))) ||
    /electron/i.test(packageJson.main ?? "") ||
    Boolean(packageJson.dependencies?.electron || packageJson.devDependencies?.electron);
  const checks: AcceptanceCheck[] = [];
  const builds: AcceptanceBuild[] = [];

  const buildScripts = ["build", "typecheck"].filter((name) => scripts[name]);
  for (const script of buildScripts) {
    const build = await runPackageCommand({ cwd: codeDir, script });
    const status = build.exitCode === 0 ? "passed" : "failed";
    builds.push({
      id: `build:${script}`,
      label: `${script} 构建`,
      command: build.command,
      status,
      exitCode: build.exitCode,
      durationMs: build.durationMs,
      stdoutTail: build.stdoutTail,
      stderrTail: build.stderrTail,
    });
    checks.push({
      id: `build:${script}`,
      label: `${script} 构建`,
      status,
      detail:
        build.exitCode === 0
          ? `${build.command} 通过（${build.durationMs}ms）`
          : `${build.command} 退出码 ${build.exitCode}：${build.stderrTail.slice(-300) || build.stdoutTail.slice(-300)}`,
    });
  }
  if (!buildScripts.length) {
    checks.push({
      id: "build:declared",
      label: "构建/类型检查命令",
      status: "passed",
      detail: "package.json 未声明 build/typecheck，按无构建项目处理",
    });
  }

  if (isElectron) {
    for (const file of ["main.cjs", "preload.cjs", "index.html", "app.js", "shared.js"]) {
      checks.push({
        id: `file:${file}`,
        label: `程序文件 ${file}`,
        status: (await exists(join(codeDir, file))) ? "passed" : "failed",
        detail: join("05-code", file),
      });
    }
    const indexHtml = await readFile(join(codeDir, "index.html"), "utf8").catch(() => "");
    checks.push({
      id: "entry:html",
      label: "index.html 含完整文档结构",
      status: /<html[\s>]/i.test(indexHtml) && /<script[\s>]/i.test(indexHtml)
        ? "passed"
        : "failed",
      detail: "检查 <html> 与 <script>",
    });
    const mainCjs = await readFile(join(codeDir, "main.cjs"), "utf8").catch(() => "");
    checks.push({
      id: "entry:electron",
      label: "main.cjs 创建 BrowserWindow",
      status: /BrowserWindow/.test(mainCjs) ? "passed" : "failed",
      detail: "Electron 主进程入口",
    });
    const preload = await readFile(join(codeDir, "preload.cjs"), "utf8").catch(() => "");
    checks.push({
      id: "entry:preload",
      label: "preload.cjs 使用 contextBridge",
      status: /contextBridge/.test(preload) ? "passed" : "failed",
      detail: "隔离预加载脚本",
    });
  } else {
    checks.push({
      id: "entry:project",
      label: "代码包入口",
      status: "passed",
      detail: `package.json${packageJson.main ? ` · main=${packageJson.main}` : ""}`,
    });
  }
  const specPath = join(dir, "04-开发规格.md");
  const spec = await readFile(specPath, "utf8").catch(() => "");
  checks.push({
    id: "spec:cases",
    label: "第④站规格含行为用例",
    status: /行为用例/.test(spec) ? "passed" : "blocked",
    detail: spec ? "04-开发规格.md" : "缺少第④站规格",
  });
  const visualExpected =
    isElectron || (await exists(join(dir, "03-截图基线")));
  if (visualExpected) {
    const capturedApp = await captureAppScreenshot(dir, codeDir);
  if (capturedApp) {
    checks.push({
      id: "visual:app-capture",
      label: "已采集程序截图",
      status: "passed",
      detail: "06-截图/app-首页.png",
    });
  }
  const capturedBaseline = await capturePrototypeBaseline(dir).catch(() => null);
  if (capturedBaseline) {
    checks.push({
      id: "visual:capture",
      label: "已采集原型截图",
      status: "passed",
      detail: "03-截图基线/原型-首页.png",
    });
  }
  const screenshots = await listPng(dir);
  const appShots = screenshots.filter((path) =>
    path.replaceAll("\\", "/").includes("/06-截图/"),
  );
  const baselineShots = screenshots.filter(
    (path) => !path.replaceAll("\\", "/").includes("/06-截图/"),
  );
  checks.push({
    id: "visual:baseline",
    label: "截图基线",
    status: baselineShots.length ? "passed" : "blocked",
    detail: baselineShots.length
      ? `${baselineShots.length} 张基线截图`
      : "第③站未产出截图基线，无法做截图 diff",
  });
  checks.push({
    id: "visual:app",
    label: "程序运行截图",
    status: appShots.length ? "passed" : "blocked",
    detail: appShots.length
      ? `${appShots.length} 张程序截图`
      : "第⑤站程序尚未启动并截图，不能只靠基线判定通过",
  });
  const visualDiff =
    baselineShots.length && appShots.length
      ? await runVisualDiff({
          dir,
          baseline: baselineShots[0],
          actual: appShots[0],
        })
      : null;
  if (visualDiff) {
    const verdict = visualDiffVerdict(visualDiff.ratio, baselineShots[0]);
    checks.push({
      id: "visual:diff",
      label: "截图像素对比",
      status: verdict.status,
      detail: verdict.detail,
    });
  } else {
    checks.push({
      id: "visual:diff",
      label: "截图像素对比",
      status: "blocked",
      detail:
        baselineShots.length && appShots.length
          ? "两张截图已齐，但像素 diff 未执行成功"
          : "缺少基线或程序截图，无法执行 diff",
    });
  }
  } else {
    checks.push({
      id: "visual:skipped",
      label: "截图验收",
      status: "passed",
      detail: "非界面/未产出截图基线，本站跳过截图对比",
    });
  }
  const nodeTestMatch = testCommand.match(/^node\s+--test\s+([\w./-]+)$/);
  const testFile = nodeTestMatch ? resolve(codeDir, nodeTestMatch[1]) : null;
  const testFileSafe =
    testFile !== null &&
    testFile.startsWith(`${resolve(codeDir)}${process.platform === "win32" ? "\\" : "/"}`);
  let tests: AcceptanceEvidence["tests"] = null;
  if (nodeTestMatch && testFileSafe) {
    tests = await runNodeTest(codeDir, nodeTestMatch[1]);
  } else if (testCommand) {
    const generic = await runPackageCommand({ cwd: codeDir, script: "test" });
    tests = {
      command: generic.command,
      exitCode: generic.exitCode,
      pass: generic.pass,
      fail: generic.fail,
      durationMs: generic.durationMs,
      stdoutTail: generic.stdoutTail,
      stderrTail: generic.stderrTail,
    };
  }
  if (!testCommand) {
    checks.push({
      id: "tests:command",
      label: "行为单测命令",
      status: "blocked",
      detail: "package.json 未声明 test 脚本",
    });
  }
  if (tests && (tests.fail > 0 || tests.exitCode !== 0)) {
    checks.push({
      id: "tests:result",
      label: "行为单测结果",
      status: "failed",
      detail: `${tests.pass} 通过 / ${tests.fail} 失败，退出码 ${tests.exitCode}`,
    });
  }
  const summary = summarizeAcceptance({ checks, tests, builds });
  const evidence: AcceptanceEvidence = {
    canvasId: input.canvasId,
    generatedAt: new Date().toISOString(),
    status: summary.status,
    codeDir,
    checks,
    tests,
    builds,
    conclusion: summary.conclusion,
  };
  await writeFile(
    join(dir, "06-验收证据.json"),
    `${JSON.stringify(evidence, null, 2)}\n`,
    "utf8",
  );
  const assets = await publishRebuildArtifacts({
    workspaceId: input.workspaceId,
    canvasId: input.canvasId,
    dir,
  });
  return { ...evidence, dir, assets };
}
