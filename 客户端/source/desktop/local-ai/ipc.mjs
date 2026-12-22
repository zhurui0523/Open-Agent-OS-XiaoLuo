/**
 * 本地大模型启动器 IPC（二期）：单通道 local-ai（action 分发）+ local-ai:event 事件推送。
 * engines 映射（text/diffusion 双引擎）、多文件模型清单、硬件门禁、TTL/自启配置。
 */
import { ipcMain, BrowserWindow, app, dialog } from "electron";
import { join } from "node:path";
import { mkdirSync, existsSync, unlinkSync, statSync } from "node:fs";
import {
  mutateState, readState, readConfig, mutateConfig, defaultStoragePath, localAiDirectory,
  customModels, resolveModel,
} from "./state.mjs";
import { detectHardware } from "./hardware.mjs";
import { ENGINE_VERSION, MODEL_MANIFEST, modelById, modelFiles, modelSizeBytes, primaryFileName, recommendedModelId, modelGate } from "./manifest.mjs";
import {
  startDownload, pauseDownload, resumeDownload, cancelDownload, getDownloadTask, setDownloadEventSink,
} from "./downloader.mjs";
import { startModel, stopEngine, notifyActivity, shutdownRuntime, engineInfo, setRuntimeEventSink } from "./runtime.mjs";

function broadcast(event) {
  for (const win of BrowserWindow.getAllWindows()) {
    try { win.webContents.send("local-ai:event", event); } catch {}
  }
}

function storagePathOf(config) {
  return config.storagePath || defaultStoragePath();
}

function customModelEntries() {
  return customModels().map((model) => {
    const exists = Boolean(model.filePath) && existsSync(model.filePath);
    const size = exists ? statSync(model.filePath).size : 0;
    const task = getDownloadTask(model.id);
    const downloading = Boolean(
      task && ["queued", "downloading", "verifying", "retrying", "paused"].includes(task.status),
    );
    return {
      id: model.id,
      name: model.name,
      modality: model.modality || "text",
      description: model.sourceUrl
        ? "开源模型地址 · " + model.sourceUrl
        : "本地模型文件 · " + (model.filePath || "未指定文件"),
      minTier: "custom",
      license: "",
      confirmHuge: false,
      context: model.context || 8192,
      fileCount: 1,
      fileName: model.filePath ? model.filePath.split(/[\\/]/).pop() : "",
      sizeBytes: size,
      installed: exists,
      downloadedBytes: size,
      downloading,
      downloadUrl: model.sourceUrl || "",
      gate: exists || downloading
        ? { ok: true, reason: "" }
        : {
            ok: false,
            reason: model.sourceUrl
              ? "模型尚未下载完成，可点击重新下载"
              : "模型文件不存在：" + (model.filePath || "未指定"),
          },
      custom: true,
      filePath: model.filePath || "",
    };
  });
}

function installedModels() {
  // 不预置任何默认模型：模型库只展示用户主动添加的本地文件或开源地址模型
  return customModelEntries();
}

export async function buildSnapshot() {
  const config = readConfig();
  const storage = storagePathOf(config);
  const hardware = await detectHardware(storage);
  const state = readState();
  const info = engineInfo();
  const engines = {
    text: { ...state.engines.text, ...info.text, engineVersion: ENGINE_VERSION },
    diffusion: { ...state.engines.diffusion, ...info.diffusion, engineVersion: ENGINE_VERSION },
  };
  const userModels = installedModels();
  const installedCustom = userModels.find((model) => model.installed);
  return {
    engines,
    // 一期兼容别名：engine 指向文本引擎
    engine: engines.text,
    hardware,
    config: { ...config, storagePath: storage },
    models: userModels,
    recommendedModelId: config.defaultModelId || installedCustom?.id || "",
  };
}

export function registerLocalAiIpc() {
  setDownloadEventSink(broadcast);
  setRuntimeEventSink(broadcast);
  ipcMain.handle("local-ai", async (_event, payload) => {
    const action = payload?.action;
    try {
      switch (action) {
        case "status":
          return { ok: true, data: await buildSnapshot() };
        case "install-engine": {
          mkdirSync(localAiDirectory(), { recursive: true });
          const config = readConfig();
          mkdirSync(storagePathOf(config), { recursive: true });
          mutateState((s) => {
            for (const kind of ["text", "diffusion"]) {
              s.engines[kind].installed = true;
              s.engines[kind].engineVersion = ENGINE_VERSION;
            }
          });
          return { ok: true };
        }
        case "set-storage-path": {
          const next = String(payload.path || "").trim();
          if (!next) throw new Error("存储路径不能为空");
          mkdirSync(next, { recursive: true });
          mutateConfig((c) => { c.storagePath = next; });
          return { ok: true };
        }
        case "set-default": {
          mutateConfig((c) => { c.defaultModelId = String(payload.modelId || ""); });
          return { ok: true };
        }
        case "set-config": {
          mutateConfig((c) => {
            if (typeof payload.idleTtlMinutes === "number") c.idleTtlMinutes = payload.idleTtlMinutes;
            if (typeof payload.autostart === "boolean") c.autostart = payload.autostart;
          });
          if (typeof payload.autostart === "boolean") {
            try { app.setLoginItemSettings({ openAtLogin: payload.autostart }); } catch {}
          }
          return { ok: true };
        }
        case "pick-model-file": {
          const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
          const result = await dialog.showOpenDialog(win, {
            title: "选择本地模型文件",
            properties: ["openFile"],
            filters: [{ name: "模型文件", extensions: ["gguf", "bin"] }],
          });
          if (result.canceled || !result.filePaths.length) return { ok: false, message: "已取消选择" };
          return { ok: true, data: { filePath: result.filePaths[0] } };
        }
        case "add-custom-model": {
          const filePath = String(payload.filePath || "").trim();
          if (!filePath) throw new Error("请选择模型文件");
          if (!existsSync(filePath)) throw new Error("模型文件不存在：" + filePath);
          if (!/\.(gguf|bin)$/i.test(filePath)) throw new Error("仅支持 .gguf / .bin 模型文件");
          const name = String(payload.name || "").trim()
            || filePath.split(/[\\/]/).pop().replace(/\.(gguf|bin)$/i, "");
          const context = Number(payload.context) > 0 ? Number(payload.context) : 8192;
          const id = "custom-" + Date.now().toString(36);
          mutateConfig((c) => {
            if (!Array.isArray(c.customModels)) c.customModels = [];
            c.customModels.push({
              id,
              name,
              modality: "text",
              context,
              filePath,
              addedAt: new Date().toISOString(),
            });
          });
          return { ok: true, data: { id } };
        }
        case "add-url-model": {
          const rawUrl = String(payload.url || "").trim();
          let parsedUrl;
          try {
            parsedUrl = new URL(rawUrl);
          } catch {
            throw new Error("请输入有效的开源模型地址");
          }
          if (!["http:", "https:"].includes(parsedUrl.protocol)) {
            throw new Error("仅支持 http / https 模型地址");
          }
          const rawFileName = decodeURIComponent(parsedUrl.pathname.split("/").pop() || "");
          if (!/\.(gguf|bin)$/i.test(rawFileName)) {
            throw new Error("地址需指向 .gguf 或 .bin 模型文件直链");
          }
          if (customModels().some((model) => model.sourceUrl === rawUrl)) {
            throw new Error("该模型地址已添加");
          }
          const config = readConfig();
          const storageDir = storagePathOf(config);
          mkdirSync(storageDir, { recursive: true });
          let fileName = rawFileName;
          let targetPath = join(storageDir, fileName);
          let suffix = 2;
          while (existsSync(targetPath)) {
            fileName = rawFileName.replace(/(\.(gguf|bin))$/i, "-" + suffix + "$1");
            targetPath = join(storageDir, fileName);
            suffix += 1;
          }
          const name = String(payload.name || "").trim()
            || rawFileName.replace(/\.(gguf|bin)$/i, "");
          const context = Number(payload.context) > 0 ? Number(payload.context) : 8192;
          const id = "custom-" + Date.now().toString(36);
          mutateConfig((c) => {
            if (!Array.isArray(c.customModels)) c.customModels = [];
            c.customModels.push({
              id,
              name,
              modality: "text",
              context,
              filePath: targetPath,
              sourceUrl: rawUrl,
              addedAt: new Date().toISOString(),
            });
          });
          broadcast({ type: "download-status", modelId: id, status: "queued" });
          await startDownload(
            { id, fileName, sizeBytes: 0, sha256: "", urls: [rawUrl] },
            storageDir,
          );
          return { ok: true, data: { id, fileName, filePath: targetPath } };
        }
        case "download-model": {
          const modelId = String(payload.modelId || "");
          const model = modelById(modelId);
          if (model) {
            const config = readConfig();
            await startDownload(model, storagePathOf(config));
            return { ok: true };
          }
          const custom = customModels().find((item) => item.id === modelId);
          if (!custom) throw new Error("模型不存在");
          if (!custom.sourceUrl) throw new Error("该模型没有可用的下载地址");
          const fileName = String(custom.filePath || "").split(/[\\/]/).pop();
          if (!fileName) throw new Error("模型保存路径无效");
          const config = readConfig();
          await startDownload(
            { id: custom.id, fileName, sizeBytes: 0, sha256: "", urls: [custom.sourceUrl] },
            storagePathOf(config),
          );
          return { ok: true };
        }
        case "pause-download":
          pauseDownload(String(payload.modelId || ""));
          return { ok: true };
        case "resume-download":
          resumeDownload(String(payload.modelId || ""));
          return { ok: true };
        case "cancel-download":
          cancelDownload(String(payload.modelId || ""));
          return { ok: true };
        case "start-model": {
          const engine = await startModel(String(payload.modelId || ""));
          return { ok: true, data: engine };
        }
        case "stop-engine": {
          const kind = payload.kind === "diffusion" || payload.kind === "text" ? payload.kind : undefined;
          await stopEngine(kind);
          return { ok: true };
        }
        case "delete-model": {
          const modelId = String(payload.modelId || "");
          // 自定义模型：移除注册信息；本地文件保留，开源地址下载的文件可一并清理
          const custom = customModels().find((m) => m.id === modelId);
          if (custom) {
            cancelDownload(modelId);
            if (custom.sourceUrl && custom.filePath) {
              const storage = storagePathOf(readConfig());
              if (custom.filePath.startsWith(storage)) {
                try { if (existsSync(custom.filePath)) unlinkSync(custom.filePath); } catch {}
                try { if (existsSync(custom.filePath + ".part")) unlinkSync(custom.filePath + ".part"); } catch {}
              }
            }
            mutateConfig((c) => {
              c.customModels = (c.customModels || []).filter((m) => m.id !== modelId);
            });
            return { ok: true };
          }
          const model = modelById(modelId);
          if (!model) throw new Error("模型不存在");
          const config = readConfig();
          for (const file of modelFiles(model)) {
            const filePath = join(storagePathOf(config), file.fileName);
            if (existsSync(filePath)) unlinkSync(filePath);
            const partPath = filePath + ".part";
            if (existsSync(partPath)) unlinkSync(partPath);
          }
          return { ok: true };
        }
        case "notify-activity": {
          const kind = payload.kind === "diffusion" || payload.kind === "text" ? payload.kind : undefined;
          notifyActivity(kind);
          return { ok: true };
        }
        default:
          throw new Error("未知操作：" + action);
      }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });
}

export function shutdownLocalAi() {
  shutdownRuntime();
}
