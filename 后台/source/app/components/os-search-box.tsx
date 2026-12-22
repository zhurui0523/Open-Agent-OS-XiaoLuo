"use client";

import { CircleAlert, LoaderCircle, Search, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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

function friendlyAction(hit: DiscoveryHit) {
  if (hit.actionHint?.includes("load_skill") || hit.kind === "skill") {
    return "可在技能库中查看并调用";
  }
  if (hit.kind === "agent") return "可交给智能体执行";
  if (hit.kind === "workflow") return "可运行工作流";
  if (hit.kind === "app") return "可打开应用使用";
  if (hit.kind === "plugin") return "可在插件中启用";
  return "";
}

export function OsSearchBox({ workspaceId }: { workspaceId: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const lastRunKeyRef = useRef("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DiscoveryResult | null>(null);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: MouseEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutside);
    return () => document.removeEventListener("mousedown", closeOnOutside);
  }, [open]);

  async function runSearch(nextQuery = query, nextKind = kind, force = false) {
    const trimmed = nextQuery.trim();
    if (!workspaceId) {
      setError("缺少工作区信息");
      setOpen(true);
      return;
    }
    if (!trimmed) {
      setError("");
      setResult(null);
      return;
    }
    const key = `${trimmed}|${nextKind}`;
    if (!force && lastRunKeyRef.current === key) return;
    lastRunKeyRef.current = key;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError("");
    setOpen(true);
    try {
      const current = new URLSearchParams(window.location.search);
      const token = current.get("token");
      const url =
        "/api/v2/capabilities/discover" +
        (token ? `?token=${encodeURIComponent(token)}` : "");
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          workspaceId,
          query: trimmed,
          kinds: nextKind ? [nextKind] : [],
          limit: 8,
          probeRuntime: true,
          ...(token ? { token } : {}),
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as DiscoveryResult & {
        error?: string;
      };
      if (seq !== requestSeqRef.current) return;
      if (!response.ok) {
        throw new Error(payload.error || `能力发现失败 (${response.status})`);
      }
      setResult(payload);
    } catch (reason) {
      if (seq !== requestSeqRef.current) return;
      setError(reason instanceof Error ? reason.message : "能力发现失败");
      setResult(null);
      lastRunKeyRef.current = "";
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      lastRunKeyRef.current = "";
      setResult(null);
      setError("");
      setLoading(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void runSearch(trimmed, kind);
    }, 500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, kind, open]);

  return (
    <div
      ref={containerRef}
      className="os-search capability-hub-search-box capability-discovery-search"
    >
      <Sparkles size={15} />
      <input
        value={query}
        onChange={(event) => {
          requestSeqRef.current += 1;
          lastRunKeyRef.current = "";
          setLoading(false);
          setQuery(event.target.value);
          setResult(null);
          setError("");
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void runSearch(query, kind, true);
          if (event.key === "Escape") setOpen(false);
        }}
        placeholder="描述任务，发现能力…"
        aria-label="能力发现搜索词"
      />
      <button
        type="button"
        className="capability-search-submit"
        aria-label="搜索能力"
        disabled={loading}
        onClick={() => {
          setOpen(true);
          void runSearch(query, kind, true);
        }}
      >
        {loading ? (
          <LoaderCircle size={14} className="spin" />
        ) : (
          <Search size={14} />
        )}
      </button>

      {open ? (
        <div className="capability-search-panel" role="search" aria-label="能力发现搜索">
          <div className="capability-search-toolbar">
            <span className="capability-search-title">
              <Sparkles size={12} /> 能力发现
            </span>
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value)}
              aria-label="能力类型筛选"
            >
              {KIND_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          {error ? (
            <div className="capability-search-error" role="alert">
              <CircleAlert size={13} /> {error}
            </div>
          ) : null}

          {loading && !result ? (
            <div className="capability-search-empty">
              <LoaderCircle size={13} className="spin" /> 正在匹配能力…
            </div>
          ) : null}

          {result ? (
            <div className="capability-search-result">
              <div className="capability-search-note">
                {result.matches.length
                  ? `找到 ${result.matchedCount} 个匹配能力${result.matches.length < result.matchedCount ? `，展示前 ${result.matches.length} 个` : ""}`
                  : "没有找到匹配的能力，换个说法试试"}
              </div>
              {result.matches.length ? (
                <div className="capability-search-hits">
                  {result.matches.map((hit) => (
                    <article className="capability-search-hit" key={hit.id}>
                      <div className="capability-search-hit-head">
                        <strong title={hit.name}>{hit.name}</strong>
                        <span className="capability-search-kind">{hit.kindLabel}</span>
                        {hit.executionReady === false ? (
                          <span className="capability-search-warn">不可执行</span>
                        ) : hit.runtimeProbe?.status === "ready" ? (
                          <span className="capability-search-ready">可执行</span>
                        ) : null}
                        {typeof hit.semanticScore === "number" && hit.semanticScore > 0 ? (
                          <span className="capability-search-score">
                            语义 {hit.semanticScore}%
                          </span>
                        ) : null}
                      </div>
                      {hit.description ? <p>{hit.description}</p> : null}
                      <div className="capability-search-next">{friendlyAction(hit)}</div>
                    </article>
                  ))}
                </div>
              ) : null}
            </div>
          ) : !loading && !error && query.trim() ? (
            <div className="capability-search-empty">按 Enter 开始搜索，或稍等自动匹配</div>
          ) : null}

          {!query.trim() && !result && !error ? (
            <div className="capability-search-empty">
              用一句话描述你要做的事，例如“做一张品牌主视觉海报”
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}