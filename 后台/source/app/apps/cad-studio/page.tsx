"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";

interface CadResult {
  ok: boolean;
  status?: string;
  result?: string;
  objects?: string;
  downloadUrl?: string;
  durationMs?: number;
  error?: string;
}

const inputStyle: CSSProperties = {
  width: "100%",
  background: "#111722",
  border: "1px solid #293243",
  borderRadius: 8,
  color: "#e6ecf8",
  padding: "9px 10px",
  fontSize: 13,
  outline: "none",
};

function DimInput(props: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label style={{ display: "grid", gap: 6, fontSize: 12, color: "#93a0b8" }}>
      {props.label}
      <input
        type="number"
        min={1}
        max={10000}
        value={props.value}
        onChange={(event) => props.onChange(Number(event.target.value))}
        style={inputStyle}
      />
    </label>
  );
}

function BoxPreview(props: { length: number; width: number; height: number }) {
  const max = Math.max(props.length, props.width, props.height, 1);
  const scale = 190 / max;
  const l = Math.max(35, props.length * scale);
  const w = Math.max(35, props.width * scale);
  const h = Math.max(35, props.height * scale);
  const face = "rgba(91,124,255,0.22)";
  const edge = "#5d78d6";
  return (
    <div
      style={{
        height: 250,
        display: "grid",
        placeItems: "center",
        perspective: 900,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          width: w,
          height: h,
          position: "relative",
          transformStyle: "preserve-3d",
          transform: "rotateX(-18deg) rotateY(-32deg)",
        }}
      >
        <div
          style={{
            position: "absolute",
            inset: 0,
            border: `1px solid ${edge}`,
            background: face,
            transform: `translateZ(${l / 2}px)`,
          }}
        />
        <div
          style={{
            position: "absolute",
            inset: 0,
            border: `1px solid ${edge}`,
            background: face,
            transform: `rotateY(180deg) translateZ(${l / 2}px)`,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: l,
            height: h,
            border: `1px solid ${edge}`,
            background: face,
            transformOrigin: "left center",
            transform: `rotateY(90deg) translateZ(${-w / 2}px)`,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: w,
            height: l,
            border: `1px solid ${edge}`,
            background: face,
            transformOrigin: "center top",
            transform: `rotateX(90deg) translateZ(${-h / 2}px)`,
          }}
        />
      </div>
    </div>
  );
}

export default function CadStudioPage() {
  const [workspaceId, setWorkspaceId] = useState("");
  const [status, setStatus] = useState("");
  const [objects, setObjects] = useState("");
  const [result, setResult] = useState("");
  const [downloadUrl, setDownloadUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [length, setLength] = useState(100);
  const [width, setWidth] = useState(60);
  const [height, setHeight] = useState(20);
  const [name, setName] = useState("Box");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setWorkspaceId(params.get("workspaceId") ?? "");
  }, []);

  const call = useCallback(
    async (action: string, extra: Record<string, unknown> = {}) => {
      if (!workspaceId) {
        setError("缺少 workspaceId，无法连接 CADStudio");
        return;
      }
      setBusy(action);
      setError("");
      try {
        const response = await fetch("/api/v2/cad-studio", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspaceId, action, ...extra }),
        });
        const payload = (await response.json().catch(() => ({ ok: false }))) as CadResult;
        if (!response.ok || !payload.ok) {
          throw new Error(payload.error || `CADStudio HTTP ${response.status}`);
        }
        if (payload.status) setStatus(payload.status);
        if (payload.objects !== undefined) setObjects(payload.objects);
        if (payload.result) setResult(payload.result);
        setDownloadUrl(payload.downloadUrl ?? "");
      } catch (nextError) {
        setError(nextError instanceof Error ? nextError.message : "CADStudio 操作失败");
      } finally {
        setBusy("");
      }
    },
    [workspaceId],
  );

  useEffect(() => {
    if (workspaceId) void call("status");
  }, [workspaceId, call]);

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#0b0f16",
        color: "#e6ecf8",
        fontFamily: "var(--font-geist-sans, system-ui, sans-serif)",
        padding: 20,
        boxSizing: "border-box",
      }}
    >
      <header style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
        <div
          style={{
            width: 34,
            height: 34,
            borderRadius: 9,
            background: "linear-gradient(145deg,#20305c,#101726)",
            border: "1px solid #33446e",
            display: "grid",
            placeItems: "center",
            fontSize: 15,
            fontWeight: 700,
            color: "#8fa7ff",
          }}
        >
          C
        </div>
        <div>
          <h1 style={{ margin: 0, fontSize: 18 }}>CADStudio</h1>
          <p style={{ margin: "3px 0 0", fontSize: 12, color: "#8491a8" }}>
            FreeCAD sidecar · 参数化实体 · STL / STEP / OBJ 导出
          </p>
        </div>
        <span
          style={{
            marginLeft: "auto",
            fontSize: 12,
            border: "1px solid #2d4a3d",
            color: "#6fe0a8",
            background: "#11251d",
            borderRadius: 999,
            padding: "4px 10px",
          }}
        >
          {status ? "FreeCAD 可用" : "检测中"}
        </span>
      </header>

      {error ? (
        <div
          style={{
            border: "1px solid #612f2f",
            background: "#2a1616",
            color: "#ffb0b0",
            borderRadius: 9,
            padding: "9px 12px",
            fontSize: 12,
            marginBottom: 12,
          }}
        >
          {error}
        </div>
      ) : null}

      <div style={{ display: "grid", gridTemplateColumns: "300px 1fr", gap: 14 }}>
        <section
          style={{
            border: "1px solid #252d3d",
            borderRadius: 12,
            background: "#0e131c",
            padding: 14,
            display: "grid",
            gap: 12,
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600 }}>长方体参数</div>
          <label style={{ display: "grid", gap: 6, fontSize: 12, color: "#93a0b8" }}>
            对象名
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              style={inputStyle}
            />
          </label>
          <DimInput label="长度 mm" value={length} onChange={setLength} />
          <DimInput label="宽度 mm" value={width} onChange={setWidth} />
          <DimInput label="高度 mm" value={height} onChange={setHeight} />
          <button
            type="button"
            disabled={busy === "create_box"}
            onClick={() => void call("create_box", { name, length, width, height })}
            style={{
              border: 0,
              borderRadius: 9,
              padding: "10px 12px",
              background: busy === "create_box" ? "#26365f" : "#4462ff",
              color: "#fff",
              fontSize: 13,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {busy === "create_box" ? "正在建模…" : "创建 / 更新实体"}
          </button>
          <div style={{ height: 1, background: "#252d3d" }} />
          <div style={{ fontSize: 12, color: "#93a0b8" }}>导出当前模型</div>
          <div style={{ display: "flex", gap: 8 }}>
            {(["stl", "step", "obj"] as const).map((format) => (
              <button
                key={format}
                type="button"
                disabled={busy === "export_model"}
                onClick={() => void call("export_model", { format })}
                style={{
                  flex: 1,
                  border: "1px solid #33405a",
                  borderRadius: 8,
                  background: "#151c2a",
                  color: "#cfd8ea",
                  padding: "8px 0",
                  fontSize: 12,
                  cursor: "pointer",
                  textTransform: "uppercase",
                }}
              >
                {format}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void call("status")}
            style={{
              border: "1px solid #33405a",
              borderRadius: 8,
              background: "transparent",
              color: "#9aa8c2",
              padding: "8px 10px",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            刷新 FreeCAD 状态
          </button>
        </section>

        <section
          style={{
            border: "1px solid #252d3d",
            borderRadius: 12,
            background: "#0e131c",
            minHeight: 520,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "12px 14px",
              borderBottom: "1px solid #252d3d",
              fontSize: 12,
              color: "#93a0b8",
            }}
          >
            <span>预览 · {length} × {width} × {height} mm</span>
            <span>
              {downloadUrl ? (
                <a
                  href={downloadUrl}
                  style={{ color: "#82a0ff", textDecoration: "none" }}
                  download
                >
                  下载导出文件
                </a>
              ) : (
                "尚未导出"
              )}
            </span>
          </div>
          <BoxPreview length={length} width={width} height={height} />
          <div
            style={{
              borderTop: "1px solid #252d3d",
              padding: 14,
              display: "grid",
              gap: 8,
              fontSize: 12,
              color: "#aebbd2",
              flex: 1,
              overflow: "auto",
            }}
          >
            <div>
              <span style={{ color: "#6f7d95" }}>FreeCAD：</span>
              {status || "等待检测"}
            </div>
            {result ? (
              <div>
                <span style={{ color: "#6f7d95" }}>最近操作：</span>
                {result}
              </div>
            ) : null}
            <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.7 }}>
              {objects || "当前模型还没有对象。输入尺寸后点“创建 / 更新实体”。"}
            </div>
            {busy ? (
              <div style={{ color: "#8fa7ff" }}>正在执行 {busy}…</div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
