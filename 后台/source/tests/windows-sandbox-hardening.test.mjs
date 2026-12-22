/**
 * Windows 沙箱纵深回归：
 * 1) 低完整性（MIC）启动器真正生效，不静默退回普通 PowerShell
 * 2) 父进程密钥环境变量不泄漏进沙箱子进程
 * 3) 工作区外写入被低完整性令牌拦截
 * 4) Job Object：主进程退出/超时后，后台孙进程整树清理，不留残留
 */
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const isWindows = process.platform === "win32";
const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "xiaoluo-sbx-hardening-"));
process.env.XIAOLUO_WORKSPACE_ROOT = tmpRoot;
process.env.XIAOLUO_SANDBOX_WIN_MIC = "on";

const { brainWorkspaceRoot, runSandboxedCommand } = await import(
  "../app/lib/brain-sandbox.ts"
);

const userId = "hardening-user";
const workspace = brainWorkspaceRoot(userId);

after(async () => {
  await rm(tmpRoot, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
});

const winOnly = { skip: !isWindows };

test("MIC 低完整性生效，且父进程密钥环境变量不进入沙箱子进程", winOnly, async () => {
  process.env.XIAOLUO_SANDBOX_PROBE_TOKEN = "secret-should-not-leak";
  try {
    const result = await runSandboxedCommand(
      userId,
      'Write-Output ("token=" + [string]$env:XIAOLUO_SANDBOX_PROBE_TOKEN); Write-Output ("nodeenv=" + [string]$env:NODE_ENV); Write-Output "workspace-ok"',
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.isolation?.level, "mic-low", `沙箱未启用低完整性: ${JSON.stringify(result.isolation)}`);
    assert.match(result.stdout, /token=\r?\n/);
    assert.ok(!result.stdout.includes("secret-should-not-leak"), "父进程密钥泄入子进程");
    assert.match(result.stdout, /nodeenv=production/);
    assert.match(result.stdout, /workspace-ok/);
  } finally {
    delete process.env.XIAOLUO_SANDBOX_PROBE_TOKEN;
  }
});

test("工作区外写入被低完整性拦截", winOnly, async () => {
  const escapeFile = path.join(path.dirname(workspace), "escape.txt");
  const command =
    "$target = Join-Path (Split-Path -Parent (Get-Location).Path) 'escape.txt'; " +
    "try { Set-Content -LiteralPath $target -Value hacked -ErrorAction Stop; Write-Output 'WROTE' } " +
    "catch { Write-Output 'DENIED' }";
  const result = await runSandboxedCommand(userId, command);
  assert.equal(result.isolation?.level, "mic-low");
  assert.match(result.stdout, /DENIED/);
  await assert.rejects(access(escapeFile), "工作区外文件不应被写入");
});

test("Job Object：主命令退出后后台孙进程被整树清理", winOnly, async () => {
  const childScript =
    "Start-Sleep -Milliseconds 2500; Set-Content -LiteralPath 'child-alive.txt' -Value alive";
  const encoded = Buffer.from(childScript, "utf16le").toString("base64");
  const command =
    'Start-Process -FilePath "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" ' +
    `-ArgumentList '-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand','${encoded}' ` +
    "-WindowStyle Hidden; " +
    "Start-Sleep -Milliseconds 300; Write-Output 'spawned'";
  const result = await runSandboxedCommand(userId, command);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /spawned/);
  await new Promise((resolve) => setTimeout(resolve, 3500));
  await assert.rejects(
    access(path.join(workspace, "child-alive.txt")),
    "主进程退出后孙进程仍存活并写入文件（Job KILL_ON_JOB_CLOSE 未生效）",
  );
});

test("超时强杀后 Job Object 同样清理后台孙进程", winOnly, async () => {
  const childScript =
    "Start-Sleep -Milliseconds 1800; Set-Content -LiteralPath 'late-child.txt' -Value alive";
  const encoded = Buffer.from(childScript, "utf16le").toString("base64");
  const command =
    'Start-Process -FilePath "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" ' +
    `-ArgumentList '-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand','${encoded}' ` +
    "-WindowStyle Hidden; " +
    "Start-Sleep -Seconds 10";
  const started = Date.now();
  const result = await runSandboxedCommand(userId, command, { timeoutMs: 2000 });
  assert.equal(result.exitCode, 124, result.stderr);
  assert.ok(Date.now() - started < 8000, "超时未在合理时间内终止");
  await new Promise((resolve) => setTimeout(resolve, 2500));
  await assert.rejects(
    access(path.join(workspace, "late-child.txt")),
    "超时后孙进程仍存活并写入文件（Job Object 树清理未生效）",
  );
});

test("Windows 沙箱脚本保持纯 ASCII，避免 PowerShell 5.1 按 ANSI 误读吞行", async () => {
  for (const rel of ["shared/sandbox/launcher.ps1", "shared/sandbox/label-low.ps1"]) {
    const text = await readFile(new URL(`../${rel}`, import.meta.url), "utf8");
    assert.match(text, /^[\x00-\x7F]*$/, `${rel} 含非 ASCII 字符，Windows PowerShell 5.1 可能解析异常`);
  }
});

test("沙箱启动器具备 Job Object 资源上限与进程树终止", async () => {
  const text = await readFile(new URL("../shared/sandbox/launcher.ps1", import.meta.url), "utf8");
  for (const needle of [
    "CreateJobObjectW",
    "SetInformationJobObject",
    "AssignProcessToJobObject",
    "TerminateJobObject",
    "0x2000",
    "0x0100",
    "0x0200",
    "0x0008",
    "CREATE_SUSPENDED",
    "CreateRestrictedToken",
    "DISABLE_MAX_PRIVILEGE",
    "CreateProcessW",
    "1314",
    "ApplyJobUiRestrictions",
    "JOBOBJECT_BASIC_UI_RESTRICTIONS",
    "0xBE",
  ]) {
    assert.ok(text.includes(needle), `launcher.ps1 缺少 ${needle}`);
  }
  // 0x2000 KILL_ON_JOB_CLOSE | 0x0100 PROCESS_MEMORY | 0x0200 JOB_MEMORY | 0x0008 ACTIVE_PROCESS
  assert.match(text, /LimitFlags\s*=\s*0x2000\s*\|\s*0x0100\s*\|\s*0x0200\s*\|\s*0x0008/);
});

test("插件 iframe 权限与 postMessage 来源边界收紧", async () => {
  const source = await readFile(
    new URL("../app/components/plugin-runtime-frame.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-pointer-lock"/);
  assert.ok(!source.includes("allow-top-navigation"), "插件 iframe 不应允许顶层导航");
  assert.ok(source.includes("event.origin !== frameOrigin"), "未校验插件消息的来源 origin");
  assert.ok(!/postMessage\([^)]*?,\s*"\*"\s*,?\s*\)/s.test(source), "插件回发仍使用宽泛 targetOrigin \"*\"");
  assert.ok(source.includes("allow=\"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'\""), "媒体/剪贴板权限声明被改动");
});