"use client";

import { Search, ShieldCheck, Sparkles, CircleAlert } from "lucide-react";
import { useState } from "react";

interface DiscoveryHit {
  id: string;
  kind: string;
  kindLabel: string;
  name: string;
  description: string;
  score: number;
  semanticScore?: number;
  reasons: string[];
  actionHint: string;
  executionReady?: boolean;
  executionChecks?: string[];
  runtimeProbe?: { status: string; latencyMs: number; detail: string };
}

interface DiscoveryResult {
  query: string;
  note: string;
  matchedCount: number;
  matches: DiscoveryHit[];
}

const KIND_OPTIONS = [
  { value: "", label: "全部能力" },
  { value: "skill", label: "技能" },
  { value: "agent", label: "智能体" },
  { value: "workflow", label: "工作流" },
  { value: "app", label: "应用" },
  { value: "plugin", label: "插件" },
];

export function CapabilityDiscoveryPanel({ workspaceId }: { workspaceId: string }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DiscoveryResult | null>(null);

  async function runSearch(nextQuery = query, nextKind = kind) {
    if (!workspaceId) {
      setError("缺少工作区信息");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const current = new URLSearchParams(window.location.search);
      const token = current.get("token");
      const url = "/api/v2/capabilities/discover" + (token ? `?token=${encodeURIComponent(token)}` : "");
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          workspaceId,
          query: nextQuery,
          kinds: nextKind ? [nextKind] : [],
          limit: 8,
          probeRuntime: true,
          ...(token ? { token } : {}),
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as DiscoveryResult & { error?: string };
      if (!response.ok) throw new Error(payload.error || `能力发现失败 (${response.status})`);
      setResult(payload);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "能力发现失败");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="registry-banner capability-discovery-panel" role="search" aria-label="能力发现搜索" style={{ display: "block", padding: 14 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <Sparkles size={16} />
        <strong>能力发现</strong>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void runSearch();
          }}
          placeholder="用自然语言描述任务，例如：做一张品牌主视觉海报"
          aria-label="能力发现搜索词"
          style={{ flex: "1 1 280px", minWidth: 220, padding: "7px 10px", borderRadius: 8, border: "1px solid var(--border, #d4d4d8)", background: "transparent" }}
        />
        <select value={kind} onChange={(event) => setKind(event.target.value)} aria-label="能力类型筛选" style={{ padding: "7px 8px", borderRadius: 8 }}>
          {KIND_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
        <button type="button" className="primary-button compact" disabled={loading} onClick={() => void runSearch()}>
          <Search size={14} /> {loading ? "检索中…" : "搜能力"}
        </button>
      </div>
      {error ? (
        <div role="alert" style={{ marginTop: 8, color: "#dc2626", fontSize: 13 }}>
          <CircleAlert size={13} /> {error}
        </div>
      ) : null}
      {result ? (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 12, opacity: 0.75, marginBottom: 6 }}>{result.note}</div>
          {result.matches.length ? (
            <div style={{ display: "grid", gap: 8 }}>
              {result.matches.map((hit) => (
                <article key={hit.id} style={{ border: "1px solid var(--border, #e4e4e7)", borderRadius: 10, padding: "8px 10px" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <strong>{hit.name}</strong>
                    <span>{hit.kindLabel}</span>
                    <span>{hit.score} 分</span>
                    {typeof hit.semanticScore === "number" && hit.semanticScore > 0 ? <span>语义 {hit.semanticScore}%</span> : null}
                    {hit.executionReady === false ? (
                      <span style={{ color: "#b45309" }}>不可执行：{(hit.executionChecks ?? []).slice(0, 2).join("、")}</span>
                    ) : hit.runtimeProbe?.status === "ready" ? (
                      <span style={{ color: "#15803d" }}><ShieldCheck size={12} /> 可执行 · 探活 {hit.runtimeProbe.latencyMs}ms</span>
                    ) : null}
                  </div>
                  {hit.description ? <p style={{ margin: "4px 0", fontSize: 13, opacity: 0.8 }}>{hit.description}</p> : null}
                  {hit.reasons.length ? <div style={{ fontSize: 12, opacity: 0.75 }}>命中理由：{hit.reasons.join("、")}</div> : null}
                  <div style={{ fontSize: 12, marginTop: 4 }}>下一步：{hit.actionHint}</div>
                </article>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
