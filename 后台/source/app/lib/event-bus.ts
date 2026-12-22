/**
 * L0 进程内领域事件总线
 *
 * outbox 负责可靠投递；这里负责把已 claim 的事件分发给订阅者。
 * 订阅者按 eventType 精确匹配，`*` 为通配。任一订阅者失败都会让整批投递失败，
 * 由 outbox 的 attempts/available_at 负责重试。
 */

export interface DomainEventEnvelope {
  id: string;
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: unknown;
  workspaceId?: string | null;
}

export type DomainEventHandler = (
  event: DomainEventEnvelope,
) => void | Promise<void>;

const handlers = new Map<string, Set<DomainEventHandler>>();

export function subscribeDomainEvent(
  eventType: string,
  handler: DomainEventHandler,
) {
  const current = handlers.get(eventType) ?? new Set<DomainEventHandler>();
  current.add(handler);
  handlers.set(eventType, current);
  return () => {
    current.delete(handler);
    if (!current.size) handlers.delete(eventType);
  };
}

export function listDomainEventSubscriptions() {
  return [...handlers.entries()].map(([eventType, set]) => ({
    eventType,
    handlers: set.size,
  }));
}

export async function publishDomainEvent(event: DomainEventEnvelope) {
  const exact = handlers.get(event.type);
  const wildcard = handlers.get("*");
  const targets = [...(exact ?? []), ...(wildcard ?? [])];
  const results: Array<{ handler: string; ok: boolean; error?: string }> = [];
  for (const handler of targets) {
    try {
      await handler(event);
      results.push({ handler: handler.name || "anonymous", ok: true });
    } catch (error) {
      results.push({
        handler: handler.name || "anonymous",
        ok: false,
        error: error instanceof Error ? error.message : "unknown",
      });
    }
  }
  const failed = results.filter((result) => !result.ok);
  if (failed.length) {
    throw new Error(
      `事件订阅者失败：${failed
        .map((result) => `${result.handler}: ${result.error}`)
        .join("; ")}`,
    );
  }
  return results;
}
