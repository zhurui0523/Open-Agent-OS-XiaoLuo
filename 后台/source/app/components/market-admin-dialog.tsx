"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle, X } from "lucide-react";

export interface MarketAdminPackageRow {
  id: string;
  packageKey: string;
  name: string;
  version: string;
  description: string;
  packageType: "skill" | "plugin";
  accessScope: string;
  published: boolean;
  trustState: string;
  publisher: { id: string; displayName: string; platformRole: string };
  updatedAt: string;
}

export interface MarketAdminSkillRow {
  name: string;
  description: string;
  publisherId: string;
  publisherName: string;
  publishedAt: string;
  official: boolean;
}

export interface MarketAdminSkillCandidate {
  name: string;
  description: string;
  source?: string;
  body?: string;
  modality?: string;
}

interface MarketAdminDialogProps {
  open: boolean;
  category: "skill" | "plugin" | "workflow";
  isSystemAdmin: boolean;
  workspaceSkills: MarketAdminSkillCandidate[];
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onRefreshSkillMarket: () => Promise<void>;
  onNotice: (text: string, tone?: "success" | "error" | "info") => void;
}

/**
 * Skill 商城 / 应用商城管理员管理弹窗。
 * 仅系统管理员可见：查看已上架内容、下架、从工作区 Skill 或插件包上架。
 */
export function MarketAdminDialog({
  open,
  category,
  isSystemAdmin,
  workspaceSkills,
  onClose,
  onRefresh,
  onRefreshSkillMarket,
  onNotice,
}: MarketAdminDialogProps) {
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [data, setData] = useState<{
    packages: MarketAdminPackageRow[];
    skillMarket: MarketAdminSkillRow[];
  }>({ packages: [], skillMarket: [] });

  const load = useCallback(async () => {
    if (!isSystemAdmin) return;
    setLoading(true);
    try {
      const resp = await fetch("/api/v2/admin/marketplace", { cache: "no-store" });
      const payload = (await resp.json().catch(() => ({}))) as {
        packages?: MarketAdminPackageRow[];
        skillMarket?: MarketAdminSkillRow[];
        error?: string;
      };
      if (!resp.ok) throw new Error(payload.error ?? `读取商城管理数据失败 (${resp.status})`);
      setData({
        packages: payload.packages ?? [],
        skillMarket: payload.skillMarket ?? [],
      });
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : "读取商城管理数据失败", "error");
    } finally {
      setLoading(false);
    }
  }, [isSystemAdmin, onNotice]);

  useEffect(() => {
    if (open && isSystemAdmin) void load();
  }, [open, isSystemAdmin, load]);

  async function runAction(payload: Record<string, unknown>, successText: string) {
    if (!isSystemAdmin) return;
    setBusy(String(payload.action) + ":" + String(payload.packageId ?? payload.name ?? ""));
    try {
      const resp = await fetch("/api/v2/admin/marketplace", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await resp.json().catch(() => ({}))) as { error?: string };
      if (!resp.ok) throw new Error(result.error ?? `商城操作失败 (${resp.status})`);
      await Promise.all([
        onRefresh(),
        category === "skill" ? onRefreshSkillMarket() : Promise.resolve(),
        load(),
      ]);
      onNotice(successText);
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : "商城操作失败", "error");
    } finally {
      setBusy("");
    }
  }

  if (!open || !isSystemAdmin || typeof document === "undefined") return null;

  const publishedPackages = data.packages.filter(
    (item) => item.published && item.packageType === category,
  );
  const candidatePackages = data.packages.filter(
    (item) => !item.published && item.packageType === category,
  );
  const publishedSkillNames = new Set(data.skillMarket.map((item) => item.name));
  const publishedPackageNames = new Set(publishedPackages.map((item) => item.name));
  const skillCandidates =
    category === "skill"
      ? workspaceSkills.filter(
          (skill) =>
            !publishedSkillNames.has(skill.name) &&
            !publishedPackageNames.has(skill.name),
        )
      : [];

  return createPortal(
    <div
      className="market-admin-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={category === "skill" ? "管理 Skill 商城" : "管理应用商城"}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="market-admin-modal">
        <header className="market-admin-head">
          <div>
            <h2>{category === "skill" ? "管理 Skill 商城" : "管理应用商城"}</h2>
            <p>仅系统管理员可上架 / 下架；普通用户只能浏览与安装已上架内容。</p>
          </div>
          <button
            type="button"
            className="market-admin-close"
            aria-label="关闭商城管理"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        {loading ? (
          <div className="market-admin-loading">
            <LoaderCircle size={16} className="spin" />
            正在读取商城内容…
          </div>
        ) : (
          <div className="market-admin-body">
            <section className="market-admin-section">
              <h3>
                已上架（
                {publishedPackages.length + (category === "skill" ? data.skillMarket.length : 0)}
                ）
              </h3>
              {category === "skill" && data.skillMarket.length > 0 && (
                <div className="market-admin-list">
                  {data.skillMarket.map((item) => {
                    const busyKey = `skill.unpublish:${item.name}`;
                    return (
                      <div className="market-admin-row" key={`skill:${item.publisherId}:${item.name}`}>
                        <div className="market-admin-row-main">
                          <strong>{item.name}</strong>
                          <small>
                            {item.official
                              ? "官方内置"
                              : `管理员上架 · ${item.publisherName || "系统管理员"}`}
                            {item.description ? ` · ${item.description}` : ""}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="secondary-button compact"
                          disabled={item.official || Boolean(busy)}
                          title={item.official ? "官方内置 Skill 不可下架" : "从 Skill 商城下架"}
                          onClick={() =>
                            void runAction(
                              {
                                action: "skill.unpublish",
                                name: item.name,
                                publisherId: item.publisherId,
                              },
                              `${item.name} 已从 Skill 商城下架。`,
                            )
                          }
                        >
                          {busy === busyKey ? "处理中…" : item.official ? "内置" : "下架"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {publishedPackages.length > 0 && (
                <div className="market-admin-list">
                  {publishedPackages.map((item) => {
                    const busyKey = `package.unpublish:${item.id}`;
                    return (
                      <div className="market-admin-row" key={`pkg:${item.id}`}>
                        <div className="market-admin-row-main">
                          <strong>{item.name}</strong>
                          <small>
                            v{item.version} · {item.publisher?.displayName || "系统管理员"} ·{" "}
                            {item.packageType === "skill" ? "Skill 包" : "应用插件"}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="secondary-button compact"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            void runAction(
                              { action: "package.unpublish", packageId: item.id },
                              `${item.name} 已从商城下架。`,
                            )
                          }
                        >
                          {busy === busyKey ? "处理中…" : "下架"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {!publishedPackages.length &&
                !(category === "skill" && data.skillMarket.length > 0) && (
                  <p className="market-admin-empty">商城暂无已上架内容。</p>
                )}
            </section>

            <section className="market-admin-section">
              <h3>添加新内容</h3>
              {category === "skill" && skillCandidates.length > 0 && (
                <div className="market-admin-list">
                  {skillCandidates.map((skill) => {
                    const busyKey = `skill.publish:${skill.name}`;
                    return (
                      <div className="market-admin-row" key={`cand-skill:${skill.name}`}>
                        <div className="market-admin-row-main">
                          <strong>{skill.name}</strong>
                          <small>
                            工作区 Skill 文件
                            {skill.description ? ` · ${skill.description}` : ""}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="hub-action is-primary"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            void runAction(
                              {
                                action: "skill.publish",
                                name: skill.name,
                                description: skill.description || "",
                                body: skill.body || `# ${skill.name}`,
                                modality: skill.modality || "text",
                              },
                              `${skill.name} 已上架到 Skill 商城。`,
                            )
                          }
                        >
                          {busy === busyKey ? "上架中…" : "上架"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {candidatePackages.length > 0 && (
                <div className="market-admin-list">
                  {candidatePackages.map((item) => {
                    const busyKey = `package.publish:${item.id}`;
                    return (
                      <div className="market-admin-row" key={`cand-pkg:${item.id}`}>
                        <div className="market-admin-row-main">
                          <strong>{item.name}</strong>
                          <small>
                            v{item.version} ·{" "}
                            {item.packageType === "skill" ? "Skill 包" : "应用插件"} ·{" "}
                            {item.accessScope === "personal" ? "私有" : item.accessScope}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="hub-action is-primary"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            void runAction(
                              { action: "package.publish", packageId: item.id },
                              `${item.name} 已上架到商城。`,
                            )
                          }
                        >
                          {busy === busyKey ? "上架中…" : "上架"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {skillCandidates.length === 0 && candidatePackages.length === 0 && (
                <p className="market-admin-empty">
                  {category === "skill"
                    ? "当前工作区没有未上架的 Skill 文件或技能包。"
                    : "当前没有未上架的应用插件包。"}
                </p>
              )}
            </section>
            <p className="market-admin-hint">
              下架后普通用户不再可见，但不会卸载用户本地已安装的副本；官方内置 Skill 不可下架。
            </p>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}