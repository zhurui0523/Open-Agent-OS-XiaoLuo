"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ModelConnection,
  ModelConnectionDraft,
  ModelProviderTemplate,
} from "../types";
import {
  ModelConnectionsPanel,
  type ModelConnectionsBackend,
} from "./model-connections-panel";

async function requestJson<T>(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(payload.error ?? "请求失败");
  return payload;
}

/**
 * 后台管理 → 官方模型：
 * 系统管理员在这里维护「小逻官方模型」（统一 API Key、所有人可见），
 * 复用 ModelConnectionsPanel 的列表 / 编辑器 / 文档导入，数据走 /api/v2/admin/official-models。
 */
export function AdminOfficialModels({
  modelProviders,
}: {
  modelProviders: ModelProviderTemplate[];
}) {
  const [models, setModels] = useState<ModelConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      const payload = await requestJson<{ models: ModelConnection[] }>(
        "/api/v2/admin/official-models",
      );
      setModels(payload.models ?? []);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取平台模型失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const backend = useMemo<ModelConnectionsBackend>(
    () => ({
      models,
      modelProviders,
      async createModel(draft: ModelConnectionDraft) {
        await requestJson("/api/v2/admin/official-models", {
          method: "POST",
          body: JSON.stringify(draft),
        });
        await reload();
      },
      async updateModel(id: string, draft: ModelConnectionDraft) {
        await requestJson("/api/v2/admin/official-models", {
          method: "PATCH",
          body: JSON.stringify({ ...draft, id }),
        });
        await reload();
      },
      async deleteModel(id: string) {
        await requestJson(
          `/api/v2/admin/official-models?id=${encodeURIComponent(id)}`,
          { method: "DELETE" },
        );
        await reload();
      },
      async setModelEnabled(id: string, enabled: boolean) {
        await requestJson("/api/v2/admin/official-models", {
          method: "PATCH",
          body: JSON.stringify({ id, enabled }),
        });
        await reload();
      },
      async testModel(id: string) {
        const payload = await requestJson<{
          model?: ModelConnection;
          probe: { ok: boolean; message: string; catalogCount?: number };
        }>("/api/v2/models/test", {
          method: "POST",
          body: JSON.stringify({ id }),
        });
        await reload();
        return {
          ok: payload.probe.ok,
          message: payload.probe.catalogCount
            ? `${payload.probe.message}，已同步 ${payload.probe.catalogCount} 个可用模型。`
            : payload.probe.message,
        };
      },
    }),
    [models, modelProviders, reload],
  );

  if (loading) {
    return <div className="ml-empty">正在读取平台模型…</div>;
  }

  return (
    <div className="admin-official-models-panel">
      {error && (
        <div className="settings-alert is-error" role="alert">
          <span>{error}</span>
        </div>
      )}
      <ModelConnectionsPanel
        backend={backend}
        scope="official"
        heading="平台模型"
        intro="平台系统自带，由管理员添加，所有用户可见可用。"
      />
    </div>
  );
}