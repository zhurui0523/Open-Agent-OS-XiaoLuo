/**
 * 原型工具——结果面板「原型」页签。
 * 两条链路：
 *   1) 自研「小逻原型工坊」：拖拽组件、右侧改属性、多页签，数据在 prototypes/<slug>/prototype.json；
 *   2) prototype-studio 生成的静态 HTML：页面清单 + 手机/平板/桌面预览。
 * 这里也提供新建、编辑入口，以及旧 HTML 预览的重载和外部打开。
 */
"use client";

import { useEffect, useMemo, useState } from "react";
import { ExternalLink, LayoutTemplate, Smartphone } from "lucide-react";
import { openExternalUrl } from "../xiaoluo-brain/components/chat/code-preview";
import {
  PrototypeStudioEditor,
  loadPrototypeDoc,
  type PrototypeDoc,
} from "./prototype-studio";
import { loadStudioDoc, makeStudioDoc, saveStudioDoc } from "./prototype/v3-io";
import type { ProtoDoc as ProtoDocV3 } from "./prototype/core/types";
import { PrototypeStudioV3 } from "./prototype/proto-studio-v3";

interface FsRow {
  path: string;
  isDir: boolean;
}

async function fsList(path: string): Promise<FsRow[]> {
  const resp = await fetch("/api/v2/brain/fs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "list", path }),
  });
  const data = (await resp.json().catch(() => ({}))) as { entries?: FsRow[]; error?: string };
  if (!resp.ok) throw new Error(data.error ?? "目录读取失败 (" + resp.status + ")");
  return data.entries ?? [];
}

const DEVICES = [
  { id: "mobile", label: "手机 375", width: "375px" },
  { id: "tablet", label: "平板 768", width: "768px" },
  { id: "desktop", label: "桌面 自适应", width: "100%" },
] as const;

const btn = {
  padding: "3px 10px",
  borderRadius: 999,
  border: "1px solid #d9dce3",
  background: "#fff",
  cursor: "pointer",
  fontSize: 12,
  color: "#333",
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
} as const;

export function PrototypeView({ baseUrl, syncNonce = 0 }: { baseUrl: string; syncNonce?: number }) {
  const [slugs, setSlugs] = useState<string[]>([]);
  const [slug, setSlug] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [page, setPage] = useState("");
  const [device, setDevice] = useState<(typeof DEVICES)[number]["id"]>("mobile");
  const [manualUrl, setManualUrl] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [listError, setListError] = useState("");
  const [visualDoc, setVisualDoc] = useState<PrototypeDoc | null>(null);
  const [v3Doc, setV3Doc] = useState<ProtoDocV3 | null>(null);
  const [loadedDocSlug, setLoadedDocSlug] = useState("");

  useEffect(() => {
    let live = true;
    fsList("prototypes")
      .then((rows) => {
        if (!live) return;
        const ds = rows.filter((r) => r.isDir).map((r) => r.path.replace(/^prototypes\/?/, "")).filter(Boolean);
        setSlugs(ds);
        if (ds.length) setSlug((cur) => (cur && ds.includes(cur) ? cur : ds[0]));
      })
      .catch(() => {
        /* prototypes/ 还不存在是常态，不是错误 */
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!slug) {
      setPages([]);
      return;
    }
    let live = true;
    fsList("prototypes/" + slug)
      .then((rows) => {
        if (!live) return;
        const hs = rows
          .filter((r) => !r.isDir && /\.(html?|htm)$/i.test(r.path))
          .map((r) => r.path.split("/").pop()!)
          .sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));
        setPages(hs);
        setPage((cur) => (cur && hs.includes(cur) ? cur : hs.includes("index.html") ? "index.html" : hs[0] ?? ""));
      })
      .catch((e) => {
        if (live) setListError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [slug]);

  useEffect(() => {
    if (!slug) {
      setVisualDoc(null);
      setV3Doc(null);
      setLoadedDocSlug("");
      return;
    }
    let live = true;
    setV3Doc(null);
    setVisualDoc(null);
    setLoadedDocSlug("");

    /** 先按 v3 读；读不到或不是 v3 再走旧版 v2 流程 */
    loadStudioDoc(slug)
      .then(async (studio) => {
        if (!live) return;
        if (studio) {
          setV3Doc(studio.doc);
          setLoadedDocSlug(slug);
          return;
        }
        const project = await loadPrototypeDoc(slug);
        if (!live) return;
        setVisualDoc(project);
        setLoadedDocSlug(slug);
      })
      .catch(() => {
        if (live) setLoadedDocSlug(slug);
      });

    return () => {
      live = false;
    };
  }, [slug]);

  const base = (manualUrl.trim() || baseUrl).replace(/\/+$/, "");
  const frameUrl = useMemo(() => {
    if (!base) return "";
    if (!page) return base + "/";
    try {
      const u = new URL(base + "/");
      u.pathname = u.pathname.replace(/\/+$/, "") + "/" + page;
      return u.toString();
    } catch {
      return base + "/" + page;
    }
  }, [base, page]);

  useEffect(() => {
    if (syncNonce) setReloadKey((k) => k + 1);
  }, [syncNonce]);

  const deviceWidth = DEVICES.find((d) => d.id === device)!.width;

  async function createVisualPrototype() {
    const nextSlug = "ui-" + Date.now().toString(36);
    const project = makeStudioDoc("未命名原型");
    try {
      setListError("");
      await saveStudioDoc(nextSlug, project);
      setSlugs((prev) => [nextSlug, ...prev.filter((s) => s !== nextSlug)]);
      setSlug(nextSlug);
      setV3Doc(project);
    } catch (e) {
      setListError(e instanceof Error ? e.message : String(e));
    }
  }

  if (slug && loadedDocSlug !== slug) {
    return (
      <div style={{ flex: 1, minHeight: 0, display: "grid", placeItems: "center", background: "#eef0f4", color: "#8a8798", fontSize: 12 }}>
        正在加载原型…
      </div>
    );
  }

  if (v3Doc) {
    return (
      <PrototypeStudioV3
        key={slug}
        slug={slug}
        doc={v3Doc}
        onSaved={(project) => setV3Doc(project)}
        projects={slugs}
        onSelectProject={(next) => setSlug(next)}
        onNewProject={() => void createVisualPrototype()}
      />
    );
  }

  if (visualDoc) {
    return (
      <PrototypeStudioEditor
        key={slug}
        slug={slug}
        doc={visualDoc}
        onSaved={(project) => setVisualDoc(project)}
        projects={slugs}
        onSelectProject={(next) => setSlug(next)}
        onNewProject={() => void createVisualPrototype()}
      />
    );
  }

  const hasHtmlPreview = pages.length > 0 && Boolean(frameUrl);

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      {hasHtmlPreview ? (
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderBottom: "1px solid #eef0f4", flexShrink: 0, flexWrap: "wrap" }}>
          <button type="button" style={{ ...btn, borderColor: "#733ee4", background: "#733ee4", color: "#fff" }} onClick={() => void createVisualPrototype()} title="新建一个可拖拽编辑的原型项目">
            <LayoutTemplate size={12} /> 新建原型
          </button>
          <select
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            disabled={!slugs.length}
            style={{ ...btn, maxWidth: 180 }}
            title="原型目录 prototypes/<slug>"
          >
            {slugs.length === 0 ? <option value="">prototypes/ 空</option> : null}
            {slugs.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <div style={{ display: "flex", gap: 4 }}>
            {DEVICES.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setDevice(d.id)}
                style={{
                  ...btn,
                  background: device === d.id ? "#f0ecfc" : "#fff",
                  color: device === d.id ? "#733ee4" : "#726f80",
                  fontWeight: device === d.id ? 600 : 400,
                }}
              >
                {d.label}
              </button>
            ))}
          </div>
          <button type="button" style={btn} title="重新加载原型页" onClick={() => setReloadKey((k) => k + 1)}>
            ⟳
          </button>
          {frameUrl ? (
            <button type="button" style={btn} title="在外部浏览器打开" onClick={() => openExternalUrl(frameUrl)}>
              <ExternalLink size={12} />
            </button>
          ) : null}
          <input
            value={manualUrl}
            onChange={(e) => setManualUrl(e.target.value)}
            placeholder={baseUrl ? "服务地址：" + baseUrl : "或手动输入原型服务 URL"}
            style={{
              flex: 1,
              minWidth: 140,
              border: "1px solid #d9dce3",
              borderRadius: 999,
              padding: "3px 12px",
              fontSize: 12,
              outline: "none",
            }}
          />
        </div>
      ) : (
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderBottom: "1px solid #eef0f4", flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span style={{ width: 26, height: 26, borderRadius: 7, background: "#f0ecfc", color: "#733ee4", display: "grid", placeItems: "center", flexShrink: 0 }}>
              <LayoutTemplate size={14} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 650, color: "#17161c" }}>原型项目</div>
              <div style={{ fontSize: 11, color: "#8a8798", marginTop: 1 }}>
                用拖拽方式搭建可交互页面
              </div>
            </div>
          </div>
          <div style={{ flex: 1 }} />
          {slugs.length ? (
            <select
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              style={{ ...btn, maxWidth: 170 }}
              title="切换原型项目"
            >
              {slugs.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            style={{ ...btn, borderColor: "#733ee4", background: "#733ee4", color: "#fff", padding: "5px 12px" }}
            onClick={() => void createVisualPrototype()}
            title="新建一个可拖拽编辑的原型项目"
          >
            <LayoutTemplate size={12} /> 新建原型
          </button>
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        {hasHtmlPreview ? (
          <div style={{ width: 150, flexShrink: 0, borderRight: "1px solid #eef0f4", overflowY: "auto", padding: "8px 6px", background: "#fafbfc" }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: "#726f80", padding: "0 6px 6px" }}>
              页面（{pages.length}）
            </div>
            {pages.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPage(p)}
                style={{
                  display: "block",
                  width: "100%",
                  textAlign: "left",
                  border: 0,
                  borderRadius: 8,
                  background: page === p ? "#f0ecfc" : "transparent",
                  color: page === p ? "#733ee4" : "#374151",
                  fontWeight: page === p ? 600 : 400,
                  padding: "5px 8px",
                  fontSize: 12,
                  cursor: "pointer",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  marginBottom: 2,
                }}
                title={p}
              >
                {p}
              </button>
            ))}
          </div>
        ) : null}
        <div style={{ flex: 1, minWidth: 0, display: "grid", placeItems: hasHtmlPreview ? (frameUrl ? "stretch" : "center") : "center", background: "#eef0f4", padding: hasHtmlPreview && frameUrl && device !== "desktop" ? 12 : 0 }}>
          {hasHtmlPreview ? (
            <iframe
              key={reloadKey + "|" + frameUrl}
              src={frameUrl}
              title="小逻原型预览"
              style={{
                width: deviceWidth,
                height: "100%",
                border: device !== "desktop" ? "1px solid #d9d8e2" : "none",
                borderRadius: device !== "desktop" ? 12 : 0,
                background: "#fff",
                margin: "0 auto",
                maxWidth: "100%",
              }}
            />
          ) : (
            <div style={{ textAlign: "center", color: "#8a8f98", fontSize: 13, padding: 20 }}>
              <div style={{ width: 64, height: 64, margin: "0 auto", borderRadius: 18, background: "#fff", display: "grid", placeItems: "center", boxShadow: "0 8px 24px rgba(15,23,42,0.06)" }}>
                <Smartphone size={28} color="#733ee4" />
              </div>
              <div style={{ fontWeight: 700, color: "#333", marginTop: 12 }}>原型工具</div>
              <div style={{ marginTop: 6, maxWidth: 360, lineHeight: 1.7 }}>
                点「新建原型」直接用拖拽搭一版；页面宽高、组件和跳转关系都在工坊里调整。
                {listError ? "（目录读取失败：" + listError + "）" : ""}
              </div>
              <button type="button" style={{ ...btn, marginTop: 14, borderColor: "#733ee4", background: "#733ee4", color: "#fff", padding: "6px 14px" }} onClick={() => void createVisualPrototype()}>
                <LayoutTemplate size={12} /> 新建原型
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
