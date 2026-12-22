"use client";

import { useEffect, useMemo, useState } from "react";

type ReviewStatus = "pending" | "approved" | "rejected";

interface ReviewItem {
  id: string;
  title: string;
  note: string;
  status: ReviewStatus;
  createdAt: string;
  updatedAt: string;
}

interface AppApiResponse {
  ok: boolean;
  error?: string;
  result?: unknown;
}

async function appApi<T>(
  workspaceId: string,
  appId: string,
  method: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const response = await fetch("/api/v2/apps/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      workspaceId,
      appId,
      method,
      args,
    }),
  });
  const payload = (await response.json().catch(() => ({ ok: false }))) as AppApiResponse;
  if (!response.ok || !payload.ok) {
    throw new Error(payload.error || `AppAPI HTTP ${response.status}`);
  }
  return payload.result as T;
}

const statusLabel: Record<ReviewStatus, string> = {
  pending: "待处理",
  approved: "已通过",
  rejected: "已驳回",
};

const statusColor: Record<ReviewStatus, string> = {
  pending: "#f5b544",
  approved: "#42c98b",
  rejected: "#f06d6d",
};

export default function ReferenceReviewPage() {
  const [workspaceId, setWorkspaceId] = useState("");
  const [appId, setAppId] = useState("app.reference.review");
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [summary, setSummary] = useState({
    total: 0,
    pending: 0,
    approved: 0,
    rejected: 0,
  });
  const [filter, setFilter] = useState<"all" | ReviewStatus>("all");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [version, setVersion] = useState("1.0.0");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setWorkspaceId(params.get("workspaceId") ?? "");
    setAppId(params.get("appId") || "app.reference.review");
  }, []);

  const load = useMemo(
    () => async (selected: "all" | ReviewStatus = filter) => {
      if (!workspaceId) return;
      setError("");
      try {
        const [nextSummary, list, app] = await Promise.all([
          appApi<typeof summary>(workspaceId, appId, "summary"),
          appApi<{ items: ReviewItem[] }>(workspaceId, appId, "list_items", {
            status: selected,
          }),
          fetch(
            `/api/v2/apps/${encodeURIComponent(appId)}?workspaceId=${encodeURIComponent(workspaceId)}`,
          ).then((response) => response.json()),
        ]);
        setSummary(nextSummary);
        setItems(list.items ?? []);
        if (app?.state?.version) setVersion(app.state.version);
      } catch (nextError) {
        setError(
          nextError instanceof Error ? nextError.message : "AppAPI 调用失败",
        );
      }
    },
    [filter, workspaceId, appId],
  );

  useEffect(() => {
    if (workspaceId) void load(filter);
  }, [workspaceId, filter, load]);

  async function addItem() {
    const value = title.trim();
    if (!value) return;
    setBusy("add");
    try {
      await appApi(workspaceId, appId, "add_item", { title: value });
      setTitle("");
      await load(filter);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "新增失败");
    } finally {
      setBusy("");
    }
  }

  async function updateItem(item: ReviewItem, status: ReviewStatus) {
    setBusy(item.id);
    try {
      await appApi(workspaceId, appId, "update_item", { id: item.id, status });
      await load(filter);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "更新失败");
    } finally {
      setBusy("");
    }
  }

  async function deleteItem(item: ReviewItem) {
    setBusy(item.id);
    try {
      await appApi(workspaceId, appId, "delete_item", { id: item.id });
      await load(filter);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "删除失败");
    } finally {
      setBusy("");
    }
  }

  async function exportCsv() {
    setBusy("export");
    try {
      const payload = await appApi<{ filename: string; content: string }>(
        workspaceId,
        appId,
        "export_csv",
      );
      const blob = new Blob([payload.content], { type: "text/csv;charset=utf-8" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = payload.filename;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "导出失败");
    } finally {
      setBusy("");
    }
  }

  return (
    <main
      style={{
        minHeight: "100vh",
        background: "#0e1117",
        color: "#e6e9ef",
        padding: "24px 28px 40px",
        fontFamily:
          'Inter, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 16,
          marginBottom: 18,
        }}
      >
        <div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              color: "#8b93a7",
              fontSize: 12,
              letterSpacing: 0.4,
            }}
          >
            <span>AGENTOS.APP/V0.1</span>
            <span style={{ opacity: 0.45 }}>·</span>
            <span>独立数据命名空间</span>
          </div>
          <h1 style={{ margin: "8px 0 4px", fontSize: 26, fontWeight: 650 }}>
            审阅看板
          </h1>
          <p style={{ margin: 0, color: "#98a0b3", fontSize: 13 }}>
            参考 App：通过 AppAPI 读写独立数据，并通过事件桥发出 review.created / updated / deleted。
          </p>
        </div>
        <div
          style={{
            border: "1px solid #2a3142",
            background: "#151a24",
            borderRadius: 10,
            padding: "8px 12px",
            fontSize: 12,
            color: "#b8c0d4",
            whiteSpace: "nowrap",
          }}
        >
          v{version} · 运行中
        </div>
      </header>

      {error ? (
        <div
          style={{
            border: "1px solid #6b2c2c",
            background: "#2a1717",
            color: "#ffb4b4",
            borderRadius: 10,
            padding: "10px 12px",
            fontSize: 13,
            marginBottom: 14,
          }}
        >
          {error}
        </div>
      ) : null}

      <section
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
          gap: 10,
          marginBottom: 18,
        }}
      >
        {[
          ["全部", summary.total, "#8aa4ff"],
          ["待处理", summary.pending, "#f5b544"],
          ["已通过", summary.approved, "#42c98b"],
          ["已驳回", summary.rejected, "#f06d6d"],
        ].map(([label, value, color]) => (
          <div
            key={String(label)}
            style={{
              border: "1px solid #252c3b",
              background: "#151a24",
              borderRadius: 12,
              padding: "12px 14px",
            }}
          >
            <div style={{ color: "#8b93a7", fontSize: 12 }}>{label}</div>
            <div style={{ color: String(color), fontSize: 24, fontWeight: 650 }}>
              {value}
            </div>
          </div>
        ))}
      </section>

      <section
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          marginBottom: 14,
          flexWrap: "wrap",
        }}
      >
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void addItem();
          }}
          placeholder="输入一条待审阅内容，回车添加"
          style={{
            flex: "1 1 260px",
            minWidth: 220,
            background: "#151a24",
            border: "1px solid #2a3142",
            color: "#e6e9ef",
            borderRadius: 9,
            padding: "10px 12px",
            fontSize: 13,
            outline: "none",
          }}
        />
        <button
          type="button"
          onClick={() => void addItem()}
          disabled={busy === "add" || !title.trim()}
          style={{
            background: "#5b6cff",
            color: "white",
            border: 0,
            borderRadius: 9,
            padding: "10px 16px",
            fontSize: 13,
            fontWeight: 600,
            cursor: "pointer",
            opacity: !title.trim() ? 0.5 : 1,
          }}
        >
          新增审阅项
        </button>
        <button
          type="button"
          onClick={() => void exportCsv()}
          disabled={busy === "export"}
          style={{
            background: "#1c2230",
            color: "#cbd3e6",
            border: "1px solid #2a3142",
            borderRadius: 9,
            padding: "10px 14px",
            fontSize: 13,
            cursor: "pointer",
          }}
        >
          导出 CSV
        </button>
      </section>

      <nav style={{ display: "flex", gap: 6, marginBottom: 10 }}>
        {(
          [
            ["all", "全部"],
            ["pending", "待处理"],
            ["approved", "已通过"],
            ["rejected", "已驳回"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setFilter(value)}
            style={{
              background: filter === value ? "#242c3d" : "transparent",
              color: filter === value ? "#e6e9ef" : "#8b93a7",
              border: "1px solid",
              borderColor: filter === value ? "#3a4560" : "transparent",
              borderRadius: 8,
              padding: "6px 10px",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      <section style={{ display: "grid", gap: 8 }}>
        {items.map((item) => (
          <article
            key={item.id}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 14,
              border: "1px solid #252c3b",
              background: "#151a24",
              borderRadius: 12,
              padding: "12px 14px",
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginBottom: 4,
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    background: statusColor[item.status],
                    display: "inline-block",
                  }}
                />
                <b
                  style={{
                    fontSize: 14,
                    fontWeight: 600,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {item.title}
                </b>
                <span style={{ color: statusColor[item.status], fontSize: 12 }}>
                  {statusLabel[item.status]}
                </span>
              </div>
              <div style={{ color: "#7f889d", fontSize: 12 }}>
                {item.note || "无备注"} · {new Date(item.createdAt).toLocaleString("zh-CN")}
              </div>
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => void updateItem(item, "approved")}
                disabled={busy === item.id}
                style={{
                  background: "#173027",
                  color: "#72e0aa",
                  border: "1px solid #235342",
                  borderRadius: 7,
                  padding: "5px 9px",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                通过
              </button>
              <button
                type="button"
                onClick={() => void updateItem(item, "rejected")}
                disabled={busy === item.id}
                style={{
                  background: "#301b1b",
                  color: "#ff9a9a",
                  border: "1px solid #5d2d2d",
                  borderRadius: 7,
                  padding: "5px 9px",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                驳回
              </button>
              <button
                type="button"
                onClick={() => void deleteItem(item)}
                disabled={busy === item.id}
                style={{
                  background: "transparent",
                  color: "#8b93a7",
                  border: "1px solid #2a3142",
                  borderRadius: 7,
                  padding: "5px 9px",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                删除
              </button>
            </div>
          </article>
        ))}
        {!items.length ? (
          <div
            style={{
              border: "1px dashed #2a3142",
              borderRadius: 12,
              padding: "30px 18px",
              textAlign: "center",
              color: "#7f889d",
              fontSize: 13,
            }}
          >
            {workspaceId
              ? "当前筛选下没有审阅项，先新增一条。"
              : "缺少 workspaceId，请从 App Center 打开此 App。"}
          </div>
        ) : null}
      </section>
    </main>
  );
}

