import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  evaluateUpdate,
  fetchUpdateManifest,
  isTerminalUpdateState,
  readBuildInfo,
  readUpdateStatus,
  updateFeedConfig,
  updateHome,
  updatePaths,
} from "../../../../../lib/app-update";
import { jsonError, requireSystemAdmin } from "../../../../../lib/auth";

function writeJsonAtomic(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  try {
    renameSync(temp, file);
  } catch {
    try {
      unlinkSync(file);
    } catch {
      // ignore
    }
    renameSync(temp, file);
  }
}

export async function POST(request: Request) {
  try {
    await requireSystemAdmin(request);
    const home = updateHome();
    const paths = updatePaths(home);
    const current = readBuildInfo(home);
    const config = updateFeedConfig();

    if (!config.feedUrl) {
      return Response.json(
        { error: "未配置更新源（UPDATE_FEED_URL）" },
        { status: 400 },
      );
    }
    const currentStatus = readUpdateStatus(home);
    if (!isTerminalUpdateState(currentStatus.state)) {
      return Response.json(
        { error: "已有更新正在进行，请等待完成", status: currentStatus },
        { status: 409 },
      );
    }
    if (existsSync(paths.lock)) {
      return Response.json(
        { error: "已有更新进程正在运行，请稍后重试" },
        { status: 409 },
      );
    }

    const manifest = await fetchUpdateManifest(config.feedUrl);
    const decision = evaluateUpdate(manifest, current.version, config);
    if (!decision.updateAvailable) {
      return Response.json(
        { error: decision.reason || "当前没有可安装的更新" },
        { status: 400 },
      );
    }

    const sourceAgent = join(home, "scripts", "update-agent.mjs");
    if (!existsSync(sourceAgent)) {
      return Response.json(
        { error: "服务端缺少 scripts/update-agent.mjs，无法执行自动更新" },
        { status: 500 },
      );
    }
    mkdirSync(paths.bin, { recursive: true });
    copyFileSync(sourceAgent, paths.runtimeAgent);

    const port = Number.parseInt(process.env.PORT ?? "3000", 10) || 3000;
    writeJsonAtomic(paths.pending, {
      manifest,
      fromVersion: current.version,
      publicKey: config.publicKey,
      allowUnsigned: config.allowUnsigned,
      port,
      pid: process.pid,
      createdAt: new Date().toISOString(),
    });
    writeJsonAtomic(paths.status, {
      state: "scheduled",
      version: manifest.version,
      fromVersion: current.version,
      message: "更新已排队，正在准备",
      progress: 5,
      updatedAt: new Date().toISOString(),
    });

    const child = spawn(
      process.execPath,
      [
        paths.runtimeAgent,
        "--home",
        home,
        "--pid",
        String(process.pid),
        "--node",
        process.execPath,
      ],
      {
        cwd: home,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: {
          ...process.env,
          UPDATE_ALLOW_INSECURE_FEED:
            process.env.UPDATE_ALLOW_INSECURE_FEED ?? "0",
        },
      },
    );
    child.unref();

    return Response.json(
      {
        ok: true,
        accepted: true,
        version: manifest.version,
        message: "更新任务已启动，服务将在准备完成后重启",
      },
      { status: 202 },
    );
  } catch (error) {
    return jsonError(error, "启动自动更新失败");
  }
}