"use client";

import {
  AlertTriangle,
  Clock3,
  Code2,
  File,
  FileImage,
  FileVideo,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { FileSystemAsset } from "../types";
import { useAppDialog } from "./app-dialog";

type TrashTask = {
  id: string;
  name: string;
  description: string;
  deletedAt: string | null;
  updatedAt: string | null;
  canvasId: string | null;
  canvasTitle: string | null;
};

type TrashProgram = {
  id: string;
  name: string;
  entry: string;
  files: Array<{ path: string; language: string; chars: number }>;
  version: number;
  updatedAt: string;
  trashedAt: string;
};

type TrashPayload = {
  tasks: TrashTask[];
  assets: FileSystemAsset[];
  programs: TrashProgram[];
  taskRetentionDays: number;
  assetRetentionDays: number;
};

type TrashFilter = "all" | "tasks" | "assets" | "programs";

function parseTimestamp(value: string | null) {
  if (!value) return null;
  const direct = new Date(value);
  if (!Number.isNaN(direct.getTime())) return direct.getTime();
  const normalized = new Date(value.replace(" ", "T"));
  return Number.isNaN(normalized.getTime()) ? null : normalized.getTime();
}

function remainingLabel(value: string | null, days: number) {
  const timestamp = parseTimestamp(value);
  if (timestamp === null) return "等待清理时间";
  const remaining = timestamp + days * 24 * 60 * 60 * 1_000 - Date.now();
  if (remaining <= 0) return "即将自动永久删除";
  const hours = Math.ceil(remaining / (60 * 60 * 1_000));
  if (hours >= 24) return `还剩 ${Math.ceil(hours / 24)} 天自动删除`;
  if (hours >= 1) return `还剩 ${hours} 小时自动删除`;
  return "将在 1 小时内自动删除";
}

function deletedLabel(value: string | null) {
  const timestamp = parseTimestamp(value);
  return timestamp === null
    ? "删除时间未知"
    : new Date(timestamp).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(
    units.length - 1,
    Math.floor(Math.log(value) / Math.log(1_024)),
  );
  return `${(value / 1_024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

async function readPayload(response: Response) {
  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
  };
  if (!response.ok) throw new Error(payload.error ?? "请求失败");
  return payload;
}

export function TrashView({
  workspaceId,
  onChanged,
}: {
  workspaceId: string;
  onChanged?: () => void;
}) {
  const dialog = useAppDialog();
  const [data, setData] = useState<TrashPayload | null>(null);
  const [filter, setFilter] = useState<TrashFilter>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(
        `/api/v2/trash?workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: "no-store" },
      );
      const payload = (await response.json().catch(() => ({}))) as
        | TrashPayload
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          "error" in payload && payload.error
            ? payload.error
            : "读取回收站失败",
        );
      }
      setData(payload as TrashPayload);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取回收站失败");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function restoreTask(task: TrashTask) {
    setBusyId(`task:${task.id}`);
    try {
      await readPayload(
        await fetch("/api/v2/projects", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: task.id, action: "restore" }),
        }),
      );
      onChanged?.();
      await load();
    } catch (cause) {
      await dialog.alert(
        cause instanceof Error ? cause.message : "恢复工作任务失败",
        { title: "恢复失败", tone: "warning" },
      );
    } finally {
      setBusyId("");
    }
  }

  async function restoreAsset(asset: FileSystemAsset) {
    setBusyId(`asset:${asset.id}`);
    try {
      await readPayload(
        await fetch("/api/v2/files", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: asset.id, action: "restore" }),
        }),
      );
      await load();
    } catch (cause) {
      await dialog.alert(
        cause instanceof Error ? cause.message : "恢复文件失败",
        { title: "恢复失败", tone: "warning" },
      );
    } finally {
      setBusyId("");
    }
  }

  async function purgeTask(task: TrashTask) {
    const confirmed = await dialog.confirm(
      `彻底删除工作任务「${task.name}」？此操作不可恢复。`,
      {
        title: "彻底删除工作任务",
        tone: "danger",
        confirmText: "彻底删除",
        cancelText: "取消",
      },
    );
    if (!confirmed) return;
    setBusyId(`task:${task.id}`);
    try {
      await readPayload(
        await fetch(
          `/api/v2/projects?id=${encodeURIComponent(task.id)}&permanent=1`,
          { method: "DELETE" },
        ),
      );
      onChanged?.();
      await load();
    } catch (cause) {
      await dialog.alert(
        cause instanceof Error ? cause.message : "彻底删除工作任务失败",
        { title: "删除失败", tone: "warning" },
      );
    } finally {
      setBusyId("");
    }
  }

  async function purgeAsset(asset: FileSystemAsset) {
    const confirmed = await dialog.confirm(
      `彻底删除文件「${asset.name}」？此操作不可恢复。`,
      {
        title: "彻底删除文件",
        tone: "danger",
        confirmText: "彻底删除",
        cancelText: "取消",
      },
    );
    if (!confirmed) return;
    setBusyId(`asset:${asset.id}`);
    try {
      await readPayload(
        await fetch(`/api/v2/files?id=${encodeURIComponent(asset.id)}`, {
          method: "DELETE",
        }),
      );
      await load();
    } catch (cause) {
      await dialog.alert(
        cause instanceof Error ? cause.message : "彻底删除文件失败",
        { title: "删除失败", tone: "warning" },
      );
    } finally {
      setBusyId("");
    }
  }

  async function restoreProgram(program: TrashProgram) {
    setBusyId(`program:${program.id}`);
    try {
      await readPayload(
        await fetch(
          `/api/v2/brain/programs/${encodeURIComponent(program.id)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "restore" }),
          },
        ),
      );
      await load();
    } catch (cause) {
      await dialog.alert(
        cause instanceof Error ? cause.message : "恢复程序失败",
        { title: "恢复失败", tone: "warning" },
      );
    } finally {
      setBusyId("");
    }
  }

  async function purgeProgram(program: TrashProgram) {
    const confirmed = await dialog.confirm(
      `彻底删除程序「${program.name}」？此操作不可恢复。`,
      {
        title: "彻底删除程序",
        tone: "danger",
        confirmText: "彻底删除",
        cancelText: "取消",
      },
    );
    if (!confirmed) return;
    setBusyId(`program:${program.id}`);
    try {
      await readPayload(
        await fetch(
          `/api/v2/brain/programs/${encodeURIComponent(program.id)}?permanent=1`,
          { method: "DELETE" },
        ),
      );
      await load();
    } catch (cause) {
      await dialog.alert(
        cause instanceof Error ? cause.message : "彻底删除程序失败",
        { title: "删除失败", tone: "warning" },
      );
    } finally {
      setBusyId("");
    }
  }

  const tasks = data?.tasks ?? [];
  const assets = data?.assets ?? [];
  const programs = data?.programs ?? [];
  const retentionDays = data?.taskRetentionDays ?? 30;
  const visibleTasks = filter === "assets" || filter === "programs" ? [] : tasks;
  const visibleAssets = filter === "tasks" || filter === "programs" ? [] : assets;
  const visiblePrograms =
    filter === "tasks" || filter === "assets" ? [] : programs;
  const total = tasks.length + assets.length + programs.length;

  return (
    <section className="content-view trash-view" aria-label="回收站">
      <header className="content-header trash-header">
        <div>
          <span className="eyebrow">RECYCLE BIN · 30 DAYS</span>
          <h1>回收站</h1>
          <p>
            已删除的工作任务，以及图片、视频、音频、文档、文本、压缩包和程序库，
            会在这里保留 {retentionDays} 天，到期后自动彻底删除。
          </p>
        </div>
        <button
          type="button"
          className="trash-refresh"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? (
            <LoaderCircle className="spin" size={15} />
          ) : (
            <RefreshCw size={15} />
          )}
          刷新
        </button>
      </header>

      <div className="trash-summary">
        <div className="trash-summary-card">
          <span className="trash-summary-icon is-task">
            <FolderOpen size={18} />
          </span>
          <div>
            <b>{tasks.length}</b>
            <small>个工作任务</small>
          </div>
        </div>
        <div className="trash-summary-card">
          <span className="trash-summary-icon is-asset">
            <FileImage size={18} />
          </span>
          <div>
            <b>{assets.length}</b>
            <small>个图片 / 视频 / 文件</small>
          </div>
        </div>
        <div className="trash-summary-card">
          <span className="trash-summary-icon is-program">
            <Code2 size={18} />
          </span>
          <div>
            <b>{programs.length}</b>
            <small>个程序库程序</small>
          </div>
        </div>
        <div className="trash-summary-card">
          <span className="trash-summary-icon is-clock">
            <Clock3 size={18} />
          </span>
          <div>
            <b>{retentionDays} 天</b>
            <small>到期自动清理</small>
          </div>
        </div>
      </div>

      <div className="trash-tabs" role="tablist" aria-label="回收站筛选">
        {(
          [
            ["all", `全部 ${total}`],
            ["tasks", `工作任务 ${tasks.length}`],
            ["assets", `文件资产 ${assets.length}`],
            ["programs", `程序库 ${programs.length}`],
          ] as const
        ).map(([id, label]) => (
          <button
            type="button"
            role="tab"
            aria-selected={filter === id}
            key={id}
            className={filter === id ? "is-active" : ""}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="trash-error" role="alert">
          <AlertTriangle size={16} />
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="trash-empty">
          <LoaderCircle className="spin" size={26} />
          <b>正在读取回收站</b>
          <small>检查已删除的工作任务与文件</small>
        </div>
      ) : total === 0 ? (
        <div className="trash-empty">
          <Trash2 size={28} />
          <b>回收站是空的</b>
          <small>删除工作任务、文件或程序后，会先出现在这里</small>
        </div>
      ) : (
        <div className="trash-list">
          {visibleTasks.map((task) => {
            const busy = busyId === `task:${task.id}`;
            return (
              <article className="trash-item" key={task.id}>
                <span className="trash-item-icon is-task">
                  <FolderOpen size={20} />
                </span>
                <div className="trash-item-main">
                  <div className="trash-item-title">
                    <b>{task.name}</b>
                    <span className="trash-item-badge">工作任务</span>
                  </div>
                  <p>
                    {task.canvasTitle && task.canvasTitle !== task.name
                      ? task.canvasTitle
                      : task.description || "独立任务工作区"}
                  </p>
                  <small>
                    删除于 {deletedLabel(task.deletedAt)}
                    <i>·</i>
                    {remainingLabel(task.deletedAt, retentionDays)}
                  </small>
                </div>
                <div className="trash-item-actions">
                  <button
                    type="button"
                    onClick={() => void restoreTask(task)}
                    disabled={busy}
                  >
                    {busy ? (
                      <LoaderCircle className="spin" size={14} />
                    ) : (
                      <RotateCcw size={14} />
                    )}
                    恢复
                  </button>
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => void purgeTask(task)}
                    disabled={busy}
                  >
                    <Trash2 size={14} />
                    彻底删除
                  </button>
                </div>
              </article>
            );
          })}

          {visibleAssets.map((asset) => {
            const busy = busyId === `asset:${asset.id}`;
            const isImage = asset.kind === "image";
            const isVideo = asset.kind === "video";
            return (
              <article className="trash-item" key={asset.id}>
                <span className="trash-item-thumb">
                  {isImage ? (
                    <img src={asset.contentUrl} alt="" />
                  ) : isVideo ? (
                    <FileVideo size={20} />
                  ) : asset.kind === "audio" ? (
                    <File size={20} />
                  ) : (
                    <File size={20} />
                  )}
                </span>
                <div className="trash-item-main">
                  <div className="trash-item-title">
                    <b>{asset.name}</b>
                    <span className="trash-item-badge is-file">
                      {isImage ? "图片" : isVideo ? "视频" : "文件"}
                    </span>
                  </div>
                  <p>
                    {asset.mimeType || asset.kind}
                    <i>·</i>
                    {formatBytes(asset.size)}
                  </p>
                  <small>
                    删除于 {deletedLabel(asset.trashedAt)}
                    <i>·</i>
                    {remainingLabel(asset.trashedAt, retentionDays)}
                  </small>
                </div>
                <div className="trash-item-actions">
                  <button
                    type="button"
                    onClick={() => void restoreAsset(asset)}
                    disabled={busy}
                  >
                    {busy ? (
                      <LoaderCircle className="spin" size={14} />
                    ) : (
                      <RotateCcw size={14} />
                    )}
                    恢复
                  </button>
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => void purgeAsset(asset)}
                    disabled={busy}
                  >
                    <Trash2 size={14} />
                    彻底删除
                  </button>
                </div>
              </article>
            );
          })}

          {visiblePrograms.map((program) => {
            const busy = busyId === `program:${program.id}`;
            return (
              <article className="trash-item" key={program.id}>
                <span className="trash-item-icon is-program">
                  <Code2 size={20} />
                </span>
                <div className="trash-item-main">
                  <div className="trash-item-title">
                    <b>{program.name}</b>
                    <span className="trash-item-badge is-program">程序库</span>
                  </div>
                  <p>
                    {program.files.length} 个文件
                    <i>·</i>
                    版本 v{program.version}
                  </p>
                  <small>
                    删除于 {deletedLabel(program.trashedAt)}
                    <i>·</i>
                    {remainingLabel(program.trashedAt, retentionDays)}
                  </small>
                </div>
                <div className="trash-item-actions">
                  <button
                    type="button"
                    onClick={() => void restoreProgram(program)}
                    disabled={busy}
                  >
                    {busy ? (
                      <LoaderCircle className="spin" size={14} />
                    ) : (
                      <RotateCcw size={14} />
                    )}
                    恢复
                  </button>
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => void purgeProgram(program)}
                    disabled={busy}
                  >
                    <Trash2 size={14} />
                    彻底删除
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
