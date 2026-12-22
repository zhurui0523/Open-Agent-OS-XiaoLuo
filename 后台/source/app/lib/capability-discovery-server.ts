/**
 * 能力发现服务端入口：统一 Manifest 加载（工作区 + 权限过滤）后做自然语言检索。
 * 供 HTTP API 与大脑工具共用，保证“接口搜到的”和“对话里搜到的”是同一套结果。
 */

import { eq } from "drizzle-orm";
import { getDb } from "../../db";
import { canvases, projects, users } from "../../db/schema";
import { loadCapabilityManifests } from "./dce";
import {
  formatCapabilityDiscovery,
  searchCapabilityManifests,
  type CapabilityDiscoveryQuery,
  type CapabilityDiscoveryResult,
} from "./capability-discovery";

export interface WorkspaceDiscoveryInput extends CapabilityDiscoveryQuery {
  workspaceId: string;
  userId: string;
  platformRole: "system_admin" | "user";
}

export interface RuntimeProbeResult {
  status: "ready" | "degraded" | "unavailable";
  checkedAt: string;
  latencyMs: number;
  detail: string;
}

function runtimeProbeUrl(manifest: { runtime?: { type?: string; entry?: string; healthPath?: string } }): string {
  const runtime = manifest.runtime ?? {};
  const raw = String(runtime.healthPath ?? "").trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  if (runtime.type === "remote-api" && /^https?:\/\//i.test(String(runtime.entry ?? ""))) {
    return String(runtime.entry);
  }
  return "";
}

/** 运行期健康探测：对声明了 healthPath/远程入口的能力真实发一次探活请求；无 URL 时退回静态可执行检查 */
export async function probeCapabilityRuntime(
  manifest: { health?: string; runtime?: { type?: string; entry?: string; healthPath?: string }; capabilities?: Array<{ enabled?: boolean }> },
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<RuntimeProbeResult> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();
  const url = runtimeProbeUrl(manifest);
  const enabledCapabilities = (manifest.capabilities ?? []).filter((item) => item.enabled);
  if (!url) {
    const healthy = manifest.health === "healthy" || manifest.health === "ready" || !manifest.health;
    return {
      status: healthy ? "ready" : "degraded",
      checkedAt,
      latencyMs: Date.now() - startedAt,
      detail: healthy
        ? "未声明远程探活地址，按本地静态可执行检查通过" + (enabledCapabilities.length ? `（${enabledCapabilities.length} 个能力项启用）` : "")
        : "未声明远程探活地址，且健康状态为 " + (manifest.health || "未知"),
    };
  }
  try {
    const fetchFn = options.fetchImpl ?? fetch;
    const response = await fetchFn(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(Math.min(3000, Math.max(300, options.timeoutMs ?? 1200))),
    });
    const latencyMs = Date.now() - startedAt;
    const reachable = response.status < 500;
    return {
      status: reachable ? "ready" : "unavailable",
      checkedAt,
      latencyMs,
      detail: `探活 ${url} 返回 HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      status: "unavailable",
      checkedAt,
      latencyMs: Date.now() - startedAt,
      detail: `探活失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function discoverWorkspaceCapabilities(
  input: WorkspaceDiscoveryInput,
): Promise<CapabilityDiscoveryResult> {
  const manifests = await loadCapabilityManifests({
    workspaceId: input.workspaceId,
    userId: input.userId,
    platformRole: input.platformRole,
  });
  const result = searchCapabilityManifests(manifests, input);
  if (input.probeRuntime && result.matches.length) {
    const byId = new Map(manifests.map((manifest) => [manifest.id, manifest]));
    await Promise.all(
      result.matches.map(async (hit) => {
        const manifest = byId.get(hit.id);
        if (!manifest) return;
        const probe = await probeCapabilityRuntime(manifest);
        hit.runtimeProbe = probe;
        if (probe.status === "unavailable") {
          hit.executionReady = false;
          hit.executionChecks = [...(hit.executionChecks ?? []), "运行期探活失败：" + probe.detail];
        }
      }),
    );
  }
  return result;
}

export async function resolveCanvasWorkspaceId(canvasId: string): Promise<string | null> {
  if (!canvasId) return null;
  const db = await getDb();
  const rows = await db
    .select({ workspaceId: projects.workspaceId })
    .from(canvases)
    .innerJoin(projects, eq(canvases.projectId, projects.id))
    .where(eq(canvases.id, canvasId))
    .limit(1);
  return rows[0]?.workspaceId ?? null;
}

/**
 * 大脑对话工具使用的入口：按画布反查所属工作区 + 当前用户平台角色，
 * 再走与 API 完全相同的权限过滤与检索。找不到画布归属时返回明确的空结果说明。
 */
export async function discoverCapabilitiesForCanvas(input: {
  userId: string;
  canvasId: string;
  query?: string;
  kinds?: string[];
  limit?: number;
  includeDisabled?: boolean;
}): Promise<CapabilityDiscoveryResult> {
  const db = await getDb();
  const [workspaceId, roleRows] = await Promise.all([
    resolveCanvasWorkspaceId(input.canvasId),
    db
      .select({ platformRole: users.platformRole })
      .from(users)
      .where(eq(users.id, input.userId))
      .limit(1),
  ]);
  if (!workspaceId) {
    return {
      query: String(input.query ?? "").trim(),
      tokens: [],
      browse: !String(input.query ?? "").trim(),
      totalVisible: 0,
      eligibleCount: 0,
      matchedCount: 0,
      kinds: {},
      matches: [],
      note: "当前画布没有关联工作区，无法检索能力注册表。",
    };
  }
  const platformRole = roleRows[0]?.platformRole === "system_admin" ? "system_admin" : "user";
  return discoverWorkspaceCapabilities({
    workspaceId,
    userId: input.userId,
    platformRole,
    query: input.query,
    kinds: input.kinds,
    limit: input.limit,
    includeDisabled: input.includeDisabled,
  });
}

export async function discoverCapabilitiesText(input: {
  userId: string;
  canvasId: string;
  query?: string;
  kinds?: string[];
  limit?: number;
}): Promise<string> {
  const result = await discoverCapabilitiesForCanvas(input);
  return formatCapabilityDiscovery(result, Math.min(10, Math.max(1, Math.trunc(Number(input.limit) || 8))));
}