/**
 * L0 统一进程 supervisor
 *
 * 所有真实子进程（App、Agent、Factory、Kernel worker、Sidecar）都先向这里申请配额，
 * 启动成功后登记 pid、资源上限与停止回调。这样 Kernel 只有一张进程表，
 * 而不是每个 runtime 各自维护一份。
 */

export type SupervisedProcessKind =
  | "app"
  | "agent"
  | "factory"
  | "kernel"
  | "sidecar";

export interface SupervisedProcess {
  id: string;
  slotId: string;
  kind: SupervisedProcessKind;
  resourceId: string;
  workspaceId: string;
  pid: number;
  command: string;
  status: "running" | "stopping";
  memoryLimitMb: number;
  cpuPercentLimit: number;
  startedAt: string;
  stop?: () => Promise<void>;
}

interface Reservation {
  id: string;
  kind: SupervisedProcessKind;
  resourceId: string;
  workspaceId: string;
  memoryMb: number;
  createdAt: number;
}

const registry = new Map<string, SupervisedProcess>();
const reservations = new Map<string, Reservation>();

function envNumber(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function supervisorLimits() {
  return {
    globalMaxProcesses: envNumber("SUPERVISOR_MAX_PROCESSES", 32),
    globalMaxMemoryMb: envNumber("SUPERVISOR_MAX_MEMORY_MB", 8192),
    workspaceMaxProcesses: envNumber("SUPERVISOR_WORKSPACE_MAX_PROCESSES", 8),
    workspaceMaxMemoryMb: envNumber("SUPERVISOR_WORKSPACE_MAX_MEMORY_MB", 4096),
  };
}

function usage(workspaceId?: string) {
  const totals = { processes: 0, memoryMb: 0 };
  const workspaceTotals = new Map<string, { processes: number; memoryMb: number }>();
  const add = (id: string, memoryMb: number) => {
    totals.processes += 1;
    totals.memoryMb += memoryMb;
    const current = workspaceTotals.get(id) ?? { processes: 0, memoryMb: 0 };
    current.processes += 1;
    current.memoryMb += memoryMb;
    workspaceTotals.set(id, current);
  };
  for (const process of registry.values()) {
    add(process.workspaceId, process.memoryLimitMb);
  }
  for (const reservation of reservations.values()) {
    add(reservation.workspaceId, reservation.memoryMb);
  }
  return {
    totals,
    workspace: workspaceId
      ? workspaceTotals.get(workspaceId) ?? { processes: 0, memoryMb: 0 }
      : null,
  };
}

/**
 * 申请一个进程槽位。超限时抛出明确错误，调用方不得继续 spawn。
 */
export function reserveSupervisedProcess(input: {
  kind: SupervisedProcessKind;
  resourceId: string;
  workspaceId: string;
  memoryLimitMb?: number;
}) {
  const limits = supervisorLimits();
  const memoryMb = Math.max(
    16,
    Math.min(
      input.memoryLimitMb && input.memoryLimitMb > 0
        ? input.memoryLimitMb
        : 256,
      4096,
    ),
  );
  const current = usage(input.workspaceId);
  if (current.totals.processes + 1 > limits.globalMaxProcesses) {
    throw new Error(
      `资源调度拒绝：全局进程数 ${current.totals.processes + 1}/${limits.globalMaxProcesses} 超限`,
    );
  }
  if (current.totals.memoryMb + memoryMb > limits.globalMaxMemoryMb) {
    throw new Error(
      `资源调度拒绝：全局内存 ${current.totals.memoryMb + memoryMb}/${limits.globalMaxMemoryMb} MB 超限`,
    );
  }
  const ws = current.workspace ?? { processes: 0, memoryMb: 0 };
  if (ws.processes + 1 > limits.workspaceMaxProcesses) {
    throw new Error(
      `资源调度拒绝：工作区进程数 ${ws.processes + 1}/${limits.workspaceMaxProcesses} 超限`,
    );
  }
  if (ws.memoryMb + memoryMb > limits.workspaceMaxMemoryMb) {
    throw new Error(
      `资源调度拒绝：工作区内存 ${ws.memoryMb + memoryMb}/${limits.workspaceMaxMemoryMb} MB 超限`,
    );
  }
  const slotId = `slot_${crypto.randomUUID()}`;
  reservations.set(slotId, {
    id: slotId,
    kind: input.kind,
    resourceId: input.resourceId,
    workspaceId: input.workspaceId,
    memoryMb,
    createdAt: Date.now(),
  });
  return { slotId, memoryLimitMb: memoryMb };
}

export function releaseSupervisedSlot(slotId: string) {
  reservations.delete(slotId);
}

export function registerSupervisedProcess(input: {
  slotId: string;
  kind: SupervisedProcessKind;
  resourceId: string;
  workspaceId: string;
  pid: number;
  command: string;
  memoryLimitMb?: number;
  cpuPercentLimit?: number;
  stop?: () => Promise<void>;
}) {
  const reservation = reservations.get(input.slotId);
  if (!reservation) {
    throw new Error("统一 supervisor 拒绝：槽位不存在或已释放");
  }
  reservations.delete(input.slotId);
  const id = `proc_${crypto.randomUUID()}`;
  const record: SupervisedProcess = {
    id,
    slotId: input.slotId,
    kind: input.kind,
    resourceId: input.resourceId,
    workspaceId: input.workspaceId,
    pid: input.pid,
    command: input.command.slice(0, 2_000),
    status: "running",
    memoryLimitMb: reservation.memoryMb,
    cpuPercentLimit: Math.max(0, Math.min(input.cpuPercentLimit ?? 0, 100)),
    startedAt: new Date().toISOString(),
    stop: input.stop,
  };
  registry.set(id, record);
  return record;
}

export function unregisterSupervisedProcess(id: string) {
  registry.delete(id);
}

export function getSupervisedProcess(id: string) {
  return registry.get(id);
}

export function listSupervisedProcesses(workspaceId?: string) {
  return [...registry.values()]
    .filter((process) => !workspaceId || process.workspaceId === workspaceId)
    .map(({ stop: _stop, ...record }) => record)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export async function stopSupervisedProcess(
  id: string,
  reason = "kernel.stop",
) {
  const record = registry.get(id);
  if (!record) throw new Error("进程不存在或已退出");
  record.status = "stopping";
  if (record.stop) {
    await record.stop();
  } else {
    try {
      process.kill(record.pid);
    } catch (error) {
      console.warn(
        `[supervisor] pid ${record.pid} 已退出或无法终止：${
          error instanceof Error ? error.message : "unknown"
        }`,
      );
    }
  }
  registry.delete(id);
  return { id, pid: record.pid, reason };
}

export function supervisorSnapshot(workspaceId?: string) {
  const limits = supervisorLimits();
  const current = usage(workspaceId);
  return {
    limits,
    usage: {
      global: current.totals,
      workspace: current.workspace ?? {
        processes: current.totals.processes,
        memoryMb: current.totals.memoryMb,
      },
    },
    processes: listSupervisedProcesses(workspaceId),
    generatedAt: new Date().toISOString(),
  };
}
