/**
 * App Installer —— 把开源软件作为 sidecar 安装到 .data/apps。
 *
 * 当前实现 FreeCAD：
 *  - 从官方 GitHub Release 读取最新 Windows 便携包；
 *  - 下载到 .data/apps/.downloads，强制校验官方 SHA-256；
 *  - 解压到 .data/apps/freecad，不写注册表、不需要管理员权限；
 *  - 生成 .data/app-bridge/adapters/freecad 适配器并写入真实 FreeCADCmd 路径。
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { clearAppAdapterCommandCache } from "./app-bridge";

const APP_ID = "freecad";
const RELEASE_API = "https://api.github.com/repos/FreeCAD/FreeCAD/releases/latest";
const USER_AGENT = "XiaoLuo-AgentOS-AppInstaller";

export type AppInstallStage =
  | "queued"
  | "resolving"
  | "downloading"
  | "verifying"
  | "extracting"
  | "configuring"
  | "succeeded"
  | "failed";

export interface AppInstallJob {
  id: string;
  appId: string;
  status: AppInstallStage;
  progress: number;
  message: string;
  version?: string;
  error?: string;
  installPath?: string;
  commandPath?: string;
  startedAt: string;
  updatedAt: string;
}

interface ReleaseAsset {
  name: string;
  url: string;
  shaUrl?: string;
  size?: number;
}

function nowIso() {
  return new Date().toISOString();
}

function appsRoot() {
  return path.join(process.cwd(), ".data", "apps");
}

function downloadsRoot() {
  return path.join(appsRoot(), ".downloads");
}

function jobsRoot() {
  return path.join(appsRoot(), ".installer-jobs");
}

function installTarget() {
  return path.join(appsRoot(), APP_ID);
}

function jobPath(id: string) {
  return path.join(jobsRoot(), id + ".json");
}

async function writeJob(job: AppInstallJob) {
  job.updatedAt = nowIso();
  await fs.mkdir(jobsRoot(), { recursive: true });
  await fs.writeFile(jobPath(job.id), JSON.stringify(job, null, 2), "utf8");
}

async function updateJob(
  job: AppInstallJob,
  patch: Partial<AppInstallJob>,
  force = false,
) {
  const nextProgress = patch.progress ?? job.progress;
  if (!force && Math.abs(nextProgress - job.progress) < 2) {
    Object.assign(job, patch);
    return;
  }
  Object.assign(job, patch);
  await writeJob(job);
}

export async function getAppInstallJob(id: string): Promise<AppInstallJob | null> {
  try {
    return JSON.parse(await fs.readFile(jobPath(id), "utf8")) as AppInstallJob;
  } catch {
    return null;
  }
}

export async function getInstalledApp(appId: string): Promise<{
  installed: boolean;
  version?: string;
  installPath?: string;
  commandPath?: string;
} | null> {
  if (appId !== APP_ID) return null;
  try {
    const meta = JSON.parse(
      await fs.readFile(path.join(installTarget(), "install.json"), "utf8"),
    ) as { version?: string; commandPath?: string };
    return {
      installed: existsSync(meta.commandPath ?? ""),
      version: meta.version,
      installPath: path.join(".data", "apps", APP_ID),
      commandPath: meta.commandPath,
    };
  } catch {
    return { installed: false, installPath: path.join(".data", "apps", APP_ID) };
  }
}

async function fetchLatestFreeCad(): Promise<{
  version: string;
  archive: ReleaseAsset;
}> {
  const response = await fetch(RELEASE_API, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error("读取 FreeCAD 官方 Release 失败：HTTP " + response.status);
  const release = (await response.json()) as {
    tag_name?: string;
    assets?: Array<{
      name?: string;
      url?: string;
      browser_download_url?: string;
      size?: number;
    }>;
  };
  const version = String(release.tag_name ?? "").replace(/^v/, "");
  if (!version) throw new Error("FreeCAD Release 缺少版本号");
  if (process.platform !== "win32") {
    throw new Error("当前 App Installer 只实现了 FreeCAD Windows 便携包；当前系统：" + process.platform);
  }
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const archive = assets.find(
    (asset) =>
      typeof asset.name === "string" &&
      /Windows-x86_64/i.test(asset.name) &&
      /\.7z$/i.test(asset.name),
  );
  if (!archive?.browser_download_url) {
    throw new Error("FreeCAD " + version + " 没有找到 Windows x86_64 便携包");
  }
  const sha = assets.find(
    (asset) =>
      typeof asset.name === "string" &&
      asset.name === archive.name + "-SHA256.txt",
  );
  return {
    version,
    archive: {
      name: String(archive.name),
      // 走 GitHub Asset API：browser_download_url 在部分网络会直连 github.com 失败，
      // API 端点会 302 到 release-assets 签名地址，Node fetch 可正常分段下载。
      url: String(archive.url || archive.browser_download_url),
      shaUrl: sha?.browser_download_url || sha?.url,
      size: typeof archive.size === "number" ? archive.size : undefined,
    },
  };
}

async function readOfficialSha(url?: string): Promise<string> {
  if (!url) throw new Error("官方 Release 未提供 SHA-256 校验文件");
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!response.ok) throw new Error("下载 SHA-256 校验文件失败：HTTP " + response.status);
  const text = await response.text();
  const match = text.match(/\b([a-fA-F0-9]{64})\b/);
  if (!match) throw new Error("SHA-256 校验文件格式无法识别");
  return match[1].toLowerCase();
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function downloadWithCurl(input: {
  url: string;
  part: string;
  total: number;
  fileName: string;
  job: AppInstallJob;
}) {
  const args = [
    "-L",
    "--http1.1",
    "--fail",
    "--retry",
    "5",
    "--retry-delay",
    "3",
    "--retry-all-errors",
    "-C",
    "-",
    "--connect-timeout",
    "30",
    "--speed-time",
    "60",
    "--speed-limit",
    "1024",
    "--max-time",
    "3600",
    "-H",
    "User-Agent: " + USER_AGENT,
    "-H",
    "Accept: application/octet-stream",
    "-o",
    input.part,
    input.url,
  ];
  let stderr = "";
  let monitorBusy = false;
  const child = spawn("curl.exe", args, {
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
    if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
  });
  const monitor = setInterval(() => {
    if (monitorBusy) return;
    monitorBusy = true;
    void fs
      .stat(input.part)
      .then((stat) =>
        updateJob(input.job, {
          status: "downloading",
          progress: input.total > 0 ? Math.min(99, Math.floor((stat.size / input.total) * 100)) : 0,
          message:
            "正在下载 " +
            input.fileName +
            "：" +
            Math.floor(stat.size / 1024 / 1024) +
            (input.total > 0
              ? " / " + Math.floor(input.total / 1024 / 1024) + " MB"
              : " MB"),
        }),
      )
      .catch(() => undefined)
      .finally(() => {
        monitorBusy = false;
      });
  }, 2_000);
  const code = await new Promise<number>((resolve, reject) => {
    child.on("error", (error) => {
      clearInterval(monitor);
      reject(error);
    });
    child.on("close", (exitCode) => {
      clearInterval(monitor);
      resolve(exitCode ?? -1);
    });
  });
  if (code !== 0) {
    throw new Error("curl 下载失败，退出码 " + code + "：" + stderr.slice(-1200));
  }
}

async function downloadArchive(
  asset: ReleaseAsset,
  target: string,
  expectedSha: string,
  job: AppInstallJob,
) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const part = target + ".part";
  const existing = existsSync(part) ? (await fs.stat(part)).size : 0;

  if (process.platform === "win32") {
    await updateJob(job, {
      status: "downloading",
      progress: 0,
      message: "正在下载 " + asset.name + "，支持断点续传",
    }, true);
    await downloadWithCurl({
      url: asset.url,
      part,
      total: asset.size || 0,
      fileName: asset.name,
      job,
    });
  } else {
    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT,
      Accept: "application/octet-stream",
    };
    if (existing > 0) headers.Range = "bytes=" + existing + "-";
    const response = await fetch(asset.url, { headers, redirect: "follow" });
    if (response.status !== 200 && response.status !== 206) {
      throw new Error("下载 FreeCAD 安装包失败：HTTP " + response.status);
    }
    const contentRange = response.headers.get("content-range");
    const total =
      (contentRange ? Number(contentRange.split("/").pop()) : 0) ||
      (response.headers.get("content-length")
        ? existing + Number(response.headers.get("content-length"))
        : asset.size || 0);
    if (!response.body) throw new Error("FreeCAD 下载响应没有内容");
    if (existing > 0 && response.status !== 206) {
      throw new Error("服务器不支持断点续传，请删除 " + part + " 后重试");
    }
    const handle = await fs.open(part, existing > 0 ? "a" : "w");
    let downloaded = existing;
    try {
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        await handle.write(value);
        downloaded += value.byteLength;
        const percent = total > 0 ? Math.min(99, Math.floor((downloaded / total) * 100)) : 0;
        await updateJob(job, {
          status: "downloading",
          progress: percent,
          message:
            "正在下载 " +
            asset.name +
            "：" +
            (total > 0
              ? Math.floor(downloaded / 1024 / 1024) + " / " + Math.floor(total / 1024 / 1024) + " MB"
              : Math.floor(downloaded / 1024 / 1024) + " MB"),
        });
      }
    } finally {
      await handle.close();
    }
  }

  const size = (await fs.stat(part)).size;
  if (asset.size && size !== asset.size) {
    throw new Error(
      "下载文件大小不一致：期望 " + asset.size + " 字节，实际 " + size + " 字节",
    );
  }
  await updateJob(job, {
    status: "verifying",
    progress: 100,
    message: "正在校验官方 SHA-256",
  }, true);
  const actual = await sha256File(part);
  if (actual !== expectedSha) {
    await fs.unlink(part).catch(() => undefined);
    throw new Error("SHA-256 校验失败，已删除下载文件。期望 " + expectedSha + "，实际 " + actual);
  }
  await fs.rename(part, target);
}

function runCommand(command: string, args: string[], cwd?: string, timeoutMs = 900_000) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(command + " 执行超时"));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 2_000_000) stdout = stdout.slice(-2_000_000);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 1_000_000) stderr = stderr.slice(-1_000_000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

async function extractArchive(archive: string, staging: string) {
  await fs.mkdir(staging, { recursive: true });
  const attempts: Array<{ command: string; args: string[] }> = [
    { command: "tar", args: ["-xf", archive, "-C", staging] },
    {
      command: "C:\\Program Files\\7-Zip\\7z.exe",
      args: ["x", "-y", "-o" + staging, archive],
    },
    {
      command: "C:\\Program Files (x86)\\7-Zip\\7z.exe",
      args: ["x", "-y", "-o" + staging, archive],
    },
  ];
  let lastError = "";
  for (const attempt of attempts) {
    if (attempt.command.includes("7-Zip") && !existsSync(attempt.command)) continue;
    try {
      const result = await runCommand(attempt.command, attempt.args, undefined, 600_000);
      if (result.code === 0) return;
      lastError = attempt.command + " 退出码 " + result.code + "：" + (result.stderr || result.stdout).slice(-1200);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Error("FreeCAD 安装包解压失败：" + lastError);
}

async function findFreeCadCmd(root: string, depth = 0): Promise<string | null> {
  if (depth > 6) return null;
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === "freecadcmd.exe") return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const found = await findFreeCadCmd(path.join(root, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

async function configureAdapter(commandPath: string, version: string) {
  const source = path.join(process.cwd(), "adapters", APP_ID);
  const adapterDir = path.join(process.cwd(), ".data", "app-bridge", "adapters", APP_ID);
  const adapterEntry = path.join(source, "adapter.py");
  if (!existsSync(adapterEntry)) throw new Error("内置 FreeCAD 适配器缺失：" + adapterEntry);
  await fs.rm(adapterDir, { recursive: true, force: true });
  await fs.mkdir(adapterDir, { recursive: true });
  await fs.copyFile(adapterEntry, path.join(adapterDir, "adapter.py"));
  const base = JSON.parse(
    await fs.readFile(path.join(source, "adapter.json"), "utf8"),
  ) as Record<string, unknown>;
  const manifest = {
    ...base,
    version,
    commandCandidates: [commandPath],
  };
  await fs.writeFile(
    path.join(adapterDir, "adapter.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8",
  );
  clearAppAdapterCommandCache();
}

async function runInstall(job: AppInstallJob) {
  const workDir = path.join(downloadsRoot(), APP_ID);
  const staging = path.join(workDir, "extract-" + job.id);
  try {
    await updateJob(job, { status: "resolving", progress: 1, message: "读取 FreeCAD 官方最新版本" }, true);
    const release = await fetchLatestFreeCad();
    job.version = release.version;
    await updateJob(job, { message: "FreeCAD " + release.version + "，准备下载" }, true);

    const sha = await readOfficialSha(release.archive.shaUrl);
    const archive = path.join(workDir, release.archive.name);
    if (existsSync(archive) && (await sha256File(archive)) === sha) {
      await updateJob(job, { status: "verifying", progress: 100, message: "本地已有安装包，SHA-256 校验通过" }, true);
    } else {
      await downloadArchive(release.archive, archive, sha, job);
    }

    await updateJob(job, { status: "extracting", progress: 0, message: "正在解压便携包，约 1–2 分钟" }, true);
    await fs.rm(staging, { recursive: true, force: true });
    await extractArchive(archive, staging);
    const command = await findFreeCadCmd(staging);
    if (!command) throw new Error("解压完成但没有找到 FreeCADCmd.exe");
    // 官方便携包把 FreeCADCmd.exe 放在包根目录；整个包根一起搬进 .data/apps/freecad。
    const appRoot = path.dirname(command);

    await updateJob(job, { status: "configuring", progress: 80, message: "正在安装到 .data/apps/freecad" }, true);
    const target = installTarget();
    const backup = target + ".bak-" + job.id;
    if (existsSync(target)) await fs.rename(target, backup);
    await fs.rename(appRoot, target);
    const installedCommand = path.join(target, path.relative(appRoot, command));
    if (!existsSync(installedCommand)) throw new Error("安装后 FreeCADCmd 不存在：" + installedCommand);

    await configureAdapter(installedCommand, release.version);
    await fs.writeFile(
      path.join(target, "install.json"),
      JSON.stringify(
        {
          appId: APP_ID,
          version: release.version,
          source: release.archive.url,
          sha256: sha,
          installedAt: nowIso(),
          commandPath: installedCommand,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );

    await updateJob(job, {
      status: "succeeded",
      progress: 100,
      message: "FreeCAD " + release.version + " 安装完成，适配器已注册",
      installPath: path.join(".data", "apps", APP_ID),
      commandPath: installedCommand,
    }, true);
    // 旧版本备份可能有 1GB+，删除很慢；先让安装任务成功，再后台清理，避免 UI 卡在“安装中”。
    void fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    void fs.rm(backup, { recursive: true, force: true }).catch(() => undefined);
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    await updateJob(job, {
      status: "failed",
      message: "安装失败",
      error: error instanceof Error ? error.message : String(error),
    }, true);
  }
}

export async function startAppInstall(input: { appId: string; userId: string }): Promise<AppInstallJob> {
  if (input.appId !== APP_ID) throw new Error("暂不支持安装：" + input.appId);
  const job: AppInstallJob = {
    id: "install_" + randomUUID(),
    appId: APP_ID,
    status: "queued",
    progress: 0,
    message: "已进入安装队列",
    startedAt: nowIso(),
    updatedAt: nowIso(),
  };
  await writeJob(job);
  void runInstall(job);
  return job;
}
