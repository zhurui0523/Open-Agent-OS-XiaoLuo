"use client";

import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  RefreshCw,
  Rocket,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

interface UpdateUser {
  platformRole?: string;
}

interface BuildInfo {
  version: string;
  commit?: string;
  builtAt?: string;
}

interface UpdateStatus {
  state: string;
  version?: string;
  fromVersion?: string;
  message?: string;
  error?: string;
  progress?: number;
  updatedAt?: string;
}

interface ManifestSummary {
  version: string;
  notes: string;
  releasedAt: string;
  size: number;
  migrations: boolean;
}

interface CheckPayload {
  ok: boolean;
  current: BuildInfo;
  configured: boolean;
  canApply: boolean;
  signedRequired: boolean;
  updateAvailable: boolean;
  reason?: string;
  signed?: boolean;
  manifest?: ManifestSummary;
  status?: UpdateStatus;
}

interface StatusPayload {
  ok: boolean;
  current: BuildInfo;
  status: UpdateStatus;
  lock?: boolean;
}

const ACTIVE_STATES = new Set([
  "scheduled",
  "downloading",
  "verifying",
  "extracting",
  "stopping",
  "backing_up",
  "replacing",
  "migrating",
  "starting",
  "verifying_server",
]);

const STATE_LABELS: Record<string, string> = {
  idle: "空闲",
  scheduled: "准备更新",
  downloading: "正在下载更新包",
  verifying: "正在校验更新包",
  extracting: "正在解包并检查文件",
  stopping: "正在停止旧服务",
  backing_up: "正在备份旧代码",
  replacing: "正在替换程序文件",
  migrating: "正在执行数据库迁移",
  starting: "正在启动新版本",
  verifying_server: "正在等待新服务就绪",
  done: "更新完成",
  failed: "更新失败",
  rolled_back: "更新失败，已自动回滚",
};

const STATE_PROGRESS: Record<string, number> = {
  idle: 0,
  scheduled: 5,
  downloading: 15,
  verifying: 30,
  extracting: 45,
  stopping: 55,
  backing_up: 65,
  replacing: 75,
  migrating: 82,
  starting: 90,
  verifying_server: 95,
  done: 100,
  failed: 100,
  rolled_back: 100,
};

const SNOOZE_KEY = "xiaoluo.update.snoozeUntil.v1";
const SKIP_KEY = "xiaoluo.update.skip.v1";
const CHANNEL_NAME = "xiaoluo-update-sync-v1";
const SIX_HOURS = 6 * 60 * 60 * 1000;
const TEN_MINUTES = 10 * 60 * 1000;

function formatBytes(bytes?: number) {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function readSkippedVersion() {
  try {
    return window.localStorage.getItem(SKIP_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeSkippedVersion(version: string) {
  try {
    window.localStorage.setItem(SKIP_KEY, version);
  } catch {
    // ignore
  }
}

function useUpdateState(user: UpdateUser) {
  const [check, setCheck] = useState<CheckPayload | null>(null);
  const [status, setStatus] = useState<UpdateStatus>({ state: "idle" });
  const [current, setCurrent] = useState<BuildInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [serverRestarting, setServerRestarting] = useState(false);
  const [skippedVersion, setSkipped] = useState("");
  const [snoozedUntil, setSnoozedUntil] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const lastCheckRef = useRef(0);
  const activeRef = useRef(false);
  const reloadTimerRef = useRef<number | null>(null);
  // 记录当前页面第一次加载时的版本：只有「更新前就打开的页面」才需要自动刷新一次。
  const startedVersionRef = useRef("");
  const handledDoneKeyRef = useRef("");
  const channelRef = useRef<BroadcastChannel | null>(null);

  const canApply =
    user.platformRole === "system_admin" && check?.canApply !== false;
  const active = ACTIVE_STATES.has(status.state);

  useEffect(() => {
    try {
      const snooze = Number(window.localStorage.getItem(SNOOZE_KEY) || 0);
      if (snooze > Date.now()) setSnoozedUntil(snooze);
      setSkipped(readSkippedVersion());
    } catch {
      // ignore
    }
  }, []);

  const broadcast = useCallback((message: Record<string, unknown>) => {
    try {
      channelRef.current?.postMessage(message);
      window.localStorage.setItem(
        "xiaoluo.update.sync.v1",
        JSON.stringify({ ...message, at: Date.now() }),
      );
    } catch {
      // ignore
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/v2/system/update/status", {
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => ({}))) as StatusPayload;
      if (!response.ok || !payload.status) return false;
      setServerRestarting(false);
      if (payload.current) {
        setCurrent(payload.current);
        if (!startedVersionRef.current) {
          startedVersionRef.current = payload.current.version;
        }
      }
      setStatus(payload.status);
      return true;
    } catch {
      setServerRestarting(true);
      return false;
    }
  }, []);

  const runCheck = useCallback(
    async (silent = false) => {
      if (!silent) setChecking(true);
      lastCheckRef.current = Date.now();
      try {
        const response = await fetch("/api/v2/system/update/check", {
          cache: "no-store",
        });
        const payload = (await response.json().catch(() => ({}))) as CheckPayload & {
          error?: string;
        };
        if (!response.ok) {
          throw new Error(payload.error || "检查更新失败");
        }
        setCheck(payload);
        if (payload.current) {
          setCurrent(payload.current);
          if (!startedVersionRef.current) {
            startedVersionRef.current = payload.current.version;
          }
        }
        if (payload.status && payload.status.state && payload.status.state !== "idle") {
          setStatus(payload.status);
        }
        setError("");
      } catch (caught) {
        if (!silent) {
          setError(caught instanceof Error ? caught.message : "检查更新失败");
        }
      } finally {
        setChecking(false);
      }
    },
    [],
  );

  const applyUpdate = useCallback(async () => {
    if (!canApply || applying) return;
    setApplying(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/v2/system/update/apply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        version?: string;
      };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || "启动更新失败");
      }
      setDialogOpen(true);
      setStatus({
        state: "scheduled",
        version: payload.version,
        fromVersion: current?.version,
        message: payload.message || "更新任务已启动",
        progress: 5,
        updatedAt: new Date().toISOString(),
      });
      broadcast({ type: "refresh-status" });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "启动更新失败");
    } finally {
      setApplying(false);
    }
  }, [applying, broadcast, canApply, current?.version]);

  // 事件绑定：定时检查、切回页面检查、多标签同步
  useEffect(() => {
    void runCheck(true);
    const timer = window.setInterval(() => {
      if (!activeRef.current) void runCheck(true);
    }, SIX_HOURS);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastCheckRef.current > TEN_MINUTES && !activeRef.current) {
        void runCheck(true);
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (event) => {
        const data = event.data as { type?: string };
        if (data?.type === "refresh-status") void refreshStatus();
        if (data?.type === "update-finished") void runCheck(true);
      };
      channelRef.current = channel;
    } catch {
      // ignore
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === "xiaoluo.update.sync.v1" && event.newValue) {
        try {
          const data = JSON.parse(event.newValue) as { type?: string };
          if (data.type === "refresh-status") void refreshStatus();
          if (data.type === "update-finished") void runCheck(true);
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("storage", onStorage);
      channel?.close();
      channelRef.current = null;
      if (reloadTimerRef.current) window.clearTimeout(reloadTimerRef.current);
    };
  }, [refreshStatus, runCheck]);

  // 进行中轮询状态
  useEffect(() => {
    activeRef.current = active;
    if (!active) return;
    let cancelled = false;
    const poll = async () => {
      while (!cancelled) {
        const ok = await refreshStatus();
        if (!cancelled && ok) {
          // 继续由下一次循环读取最新状态；退出条件由下面的 effect 驱动
          await new Promise((resolve) => window.setTimeout(resolve, 1200));
        } else {
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
    };
  }, [active, refreshStatus]);

  // 终态处理：完成 / 回滚 / 失败
  useEffect(() => {
    if (status.state === "done") {
      const doneVersion = status.version || check?.manifest?.version || "";
      const versionNow = current?.version || startedVersionRef.current || "";
      const doneKey = `${doneVersion}:${status.updatedAt || ""}`;
      if (versionNow && doneVersion && versionNow === doneVersion) {
        if (handledDoneKeyRef.current === doneKey) return;
        handledDoneKeyRef.current = doneKey;
        setNotice(`已更新到 ${doneVersion}`);
        broadcast({ type: "update-finished" });
        const startedVersion = startedVersionRef.current;
        // 只有更新前加载的旧页面才刷新；刷新后的新页面 current 已是新版本，不能再次 reload，
        // 否则 status=done 会一直命中并造成每两秒刷新一次的循环。
        if (startedVersion && startedVersion !== doneVersion && !reloadTimerRef.current) {
          reloadTimerRef.current = window.setTimeout(() => {
            window.location.reload();
          }, 2000);
        }
        void runCheck(true);
      }
    } else if (status.state === "rolled_back" || status.state === "failed") {
      setError(
        `${status.message || "更新失败"}${status.error ? `：${status.error}` : ""}`,
      );
      setDialogOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.state, status.version, status.updatedAt, current?.version]);

  const available = Boolean(
    check?.updateAvailable &&
      check.manifest &&
      status.state !== "done" &&
      !active,
  );
  const newVersion = check?.manifest?.version ?? "";
  const isSkipped = Boolean(newVersion && skippedVersion === newVersion);
  const isSnoozed = snoozedUntil > Date.now();
  const bannerVisible =
    active ||
    (available && !isSkipped && !isSnoozed) ||
    (status.state === "done" && dialogOpen);

  const skipVersion = () => {
    if (!newVersion) return;
    writeSkippedVersion(newVersion);
    setSkipped(newVersion);
    setDialogOpen(false);
    broadcast({ type: "refresh-status" });
  };
  const snooze = () => {
    const until = Date.now() + SIX_HOURS;
    try {
      window.localStorage.setItem(SNOOZE_KEY, String(until));
    } catch {
      // ignore
    }
    setSnoozedUntil(until);
  };

  return {
    check,
    status,
    current,
    checking,
    applying,
    error,
    notice,
    serverRestarting,
    canApply,
    active,
    available,
    bannerVisible,
    dialogOpen,
    setDialogOpen,
    runCheck,
    applyUpdate,
    skipVersion,
    snooze,
    progress: status.progress ?? STATE_PROGRESS[status.state] ?? 0,
  };
}

function StepList({ status }: { status: UpdateStatus }) {
  const steps = [
    ["downloading", "下载更新包"],
    ["verifying", "校验 sha256 与签名"],
    ["extracting", "安全解包"],
    ["stopping", "停止旧服务"],
    ["replacing", "备份并替换程序文件"],
    ["migrations", "数据库迁移（如需要）"],
    ["verifying_server", "启动并校验新版本"],
  ];
  const order = [
    "scheduled",
    "downloading",
    "verifying",
    "extracting",
    "stopping",
    "backing_up",
    "replacing",
    "migrating",
    "starting",
    "verifying_server",
    "done",
  ];
  const currentIndex =
    status.state === "rolled_back" || status.state === "failed"
      ? -1
      : order.indexOf(status.state);
  const indexOfStep = (step: string) => {
    if (step === "migrations") return order.indexOf("migrating");
    return order.indexOf(step);
  };
  return (
    <ul className="update-steps">
      {steps.map(([key, label]) => {
        const target = indexOfStep(key);
        const done =
          currentIndex >= 0 &&
          (key === "migrations"
            ? order.indexOf("migrating") >= 0 &&
              currentIndex > order.indexOf("migrating")
            : currentIndex > target);
        const running =
          status.state === key ||
          (key === "migrations" && status.state === "migrating") ||
          (key === "verifying_server" &&
            (status.state === "verifying_server" || status.state === "starting"));
        return (
          <li
            key={key}
            className={
              done ? "is-done" : running ? "is-running" : ""
            }
          >
            {done ? (
              <CheckCircle2 size={15} />
            ) : running ? (
              <RefreshCw size={15} className="spin" />
            ) : (
              <span className="update-step-dot" />
            )}
            <span>{label}</span>
          </li>
        );
      })}
    </ul>
  );
}

function UpdateProgressDialog({
  status,
  progress,
  serverRestarting,
  error,
  onClose,
}: {
  status: UpdateStatus;
  progress: number;
  serverRestarting: boolean;
  error: string;
  onClose: () => void;
}) {
  const failed = status.state === "failed" || status.state === "rolled_back";
  const done = status.state === "done";
  const message = serverRestarting
    ? "服务正在重启，页面会自动恢复…"
    : status.message || STATE_LABELS[status.state] || "处理中";
  return (
    <div className="update-backdrop" role="presentation">
      <section
        className="update-modal"
        role="dialog"
        aria-modal="true"
        aria-label="系统更新进度"
      >
        <header>
          <div>
            <span className="eyebrow">SYSTEM UPDATE</span>
            <h3>{done ? "更新完成" : failed ? "更新未完成" : "正在更新小逻"}</h3>
          </div>
          {(done || failed) && (
            <button type="button" className="update-icon-btn" onClick={onClose}>
              <X size={17} />
            </button>
          )}
        </header>
        <div className="update-progress-head">
          <span>{message}</span>
          <strong>{Math.round(progress)}%</strong>
        </div>
        <div className="update-progress-track">
          <div
            className={
              "update-progress-fill" +
              (failed ? " is-error" : done ? " is-success" : "")
            }
            style={{ width: `${Math.max(3, Math.min(100, progress))}%` }}
          />
        </div>
        {!failed && (
          <p className="update-note">
            更新期间不要关闭服务器电源；旧版本代码会备份，启动失败会自动回滚，配置与数据目录不受影响。
          </p>
        )}
        {failed && (
          <div className="update-alert is-error">
            <AlertTriangle size={15} />
            <span>{error || status.error || status.message}</span>
          </div>
        )}
        {status.state !== "idle" && status.state !== "done" && (
          <StepList status={status} />
        )}
        {done && (
          <div className="update-alert is-success">
            <CheckCircle2 size={15} />
            <span>新版本已就绪，页面将在两秒后自动刷新。</span>
          </div>
        )}
      </section>
    </div>
  );
}

export function UpdateBanner({ user }: { user: UpdateUser }) {
  const state = useUpdateState(user);
  const { check, status, available, active } = state;
  if (!state.bannerVisible) return null;
  const manifest = check?.manifest;
  return (
    <>
      <div
        className={"update-banner" + (active ? " is-active" : "")}
        role="status"
      >
        {active ? (
          <>
            <RefreshCw size={16} className="spin" />
            <span>
              {state.serverRestarting
                ? "服务重启中，请稍候…"
                : status.message || STATE_LABELS[status.state] || "更新中"}
              <b> {Math.round(state.progress)}%</b>
            </span>
            <button
              type="button"
              className="update-banner-link"
              onClick={() => state.setDialogOpen(true)}
            >
              查看进度
            </button>
          </>
        ) : (
          <>
            <ArrowUpCircle size={17} />
            <span>
              发现新版本 <b>{manifest?.version}</b>
              （当前 {state.current?.version}）
            </span>
            <button
              type="button"
              className="update-banner-primary"
              disabled={!state.canApply || state.applying}
              title={
                state.canApply ? "" : "仅系统管理员可以执行更新"
              }
              onClick={() => {
                state.setDialogOpen(true);
                void state.applyUpdate();
              }}
            >
              <Rocket size={14} />
              {state.applying
                ? "启动中…"
                : state.canApply
                  ? "立即更新"
                  : "仅管理员可更新"}
            </button>
            <button
              type="button"
              className="update-banner-link"
              onClick={state.snooze}
            >
              稍后
            </button>
            <button
              type="button"
              className="update-banner-link"
              onClick={state.skipVersion}
            >
              跳过
            </button>
          </>
        )}
        {state.error && !active && (
          <span className="update-banner-error">{state.error}</span>
        )}
      </div>
      {(state.dialogOpen || active) && (
        <UpdateProgressDialog
          status={status}
          progress={state.progress}
          serverRestarting={state.serverRestarting}
          error={state.error}
          onClose={() => state.setDialogOpen(false)}
        />
      )}
    </>
  );
}

export function UpdatePanel({ user }: { user: UpdateUser }) {
  const state = useUpdateState(user);
  const { check, status, current, available } = state;
  const manifest = check?.manifest;
  const lastUpdated = useMemo(() => {
    if (!status.updatedAt) return "";
    try {
      return new Date(status.updatedAt).toLocaleString("zh-CN");
    } catch {
      return status.updatedAt;
    }
  }, [status.updatedAt]);
  return (
    <div className="update-panel">
      <div className="settings-section-heading">
        <div>
          <h3>系统更新</h3>
          <p>
            检查新版本、下载并自动替换程序；配置、数据库和用户数据目录不会被覆盖。
          </p>
        </div>
        <button
          type="button"
          className="update-btn"
          disabled={state.checking || state.active}
          onClick={() => void state.runCheck(false)}
        >
          <RefreshCw size={14} className={state.checking ? "spin" : ""} />
          {state.checking ? "检查中…" : "检查更新"}
        </button>
      </div>

      <div className="update-card">
        <div className="update-row">
          <span>当前版本</span>
          <strong>{current?.version ?? "读取中…"}</strong>
        </div>
        {current?.builtAt && (
          <div className="update-row">
            <span>构建时间</span>
            <code>{current.builtAt}</code>
          </div>
        )}
        {current?.commit && (
          <div className="update-row">
            <span>提交</span>
            <code>{current.commit.slice(0, 12)}</code>
          </div>
        )}
        <div className="update-row">
          <span>更新源</span>
          <strong>{check?.configured ? "已配置" : "未配置（UPDATE_FEED_URL）"}</strong>
        </div>
        <div className="update-row">
          <span>清单签名</span>
          <strong>
            {check?.signedRequired ? "强制校验 Ed25519 签名" : "未配置公钥"}
          </strong>
        </div>
      </div>

      {state.error && (
        <div className="update-alert is-error">
          <AlertTriangle size={15} />
          <span>{state.error}</span>
        </div>
      )}
      {state.notice && (
        <div className="update-alert is-success">
          <CheckCircle2 size={15} />
          <span>{state.notice}</span>
        </div>
      )}
      {!state.error && check?.reason && !available && !state.active && (
        <p className="update-note">{check.reason}</p>
      )}

      {available && manifest && (
        <div className="update-card update-available">
          <div className="update-available-head">
            <div>
              <span className="eyebrow">NEW VERSION</span>
              <h4>{manifest.version}</h4>
            </div>
            {manifest.size > 0 && (
              <span className="update-size">{formatBytes(manifest.size)}</span>
            )}
          </div>
          {manifest.releasedAt && (
            <p className="update-note">发布时间：{manifest.releasedAt}</p>
          )}
          {manifest.notes && <pre className="update-notes">{manifest.notes}</pre>}
          {manifest.migrations && (
            <p className="update-note">此版本包含数据库迁移（只做加法并保持向后兼容）。</p>
          )}
          <div className="update-actions">
            <button
              type="button"
              className="update-btn is-primary"
              disabled={!state.canApply || state.applying}
              onClick={() => void state.applyUpdate()}
            >
              <Download size={15} />
              {state.applying
                ? "正在启动更新…"
                : state.canApply
                  ? "下载并立即更新"
                  : "仅系统管理员可更新"}
            </button>
          </div>
        </div>
      )}

      {state.active && (
        <div className="update-card">
          <div className="update-progress-head">
            <span>
              {state.serverRestarting
                ? "服务重启中，请稍候…"
                : status.message || STATE_LABELS[status.state] || "更新中"}
            </span>
            <strong>{Math.round(state.progress)}%</strong>
          </div>
          <div className="update-progress-track">
            <div
              className="update-progress-fill"
              style={{ width: `${Math.max(3, state.progress)}%` }}
            />
          </div>
          <StepList status={status} />
        </div>
      )}

      {(status.state === "failed" || status.state === "rolled_back") &&
        !state.active && (
          <div className="update-alert is-error">
            <AlertTriangle size={15} />
            <span>
              {status.message}
              {status.error ? `：${status.error}` : ""}
              {lastUpdated ? `（${lastUpdated}）` : ""}
            </span>
          </div>
        )}
      {status.state === "done" && !state.active && (
        <div className="update-alert is-success">
          <CheckCircle2 size={15} />
          <span>
            已成功更新到 {status.version}
            {lastUpdated ? `（${lastUpdated}）` : ""}
          </span>
        </div>
      )}
    </div>
  );
}