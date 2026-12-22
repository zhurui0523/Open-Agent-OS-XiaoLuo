/**
 * 小逻 v3 —— 服务 seam 注册表（P1-6：学 DSH capability seam，不引 Cordis）
 *
 * 目的：把「引擎要用的外部能力」从具体实现里抽成 key → provider 的注册表。
 * 现有 ChatAgentPorts 的字段（LLM / 文件 / 命令 / UI）原样作为默认 provider 注册；
 * 宿主或测试可以用 register / useProfile 换掉任一 provider，而不改调用方代码。
 *
 * 约定：
 *  - 只有显式注册过的 key 才能 resolve；缺省返回 undefined，不猜默认实现；
 *  - register 返回注销函数，便于宿主热替换/测试清理；
 *  - 不引入事件总线、不引生命周期容器，保持零依赖。
 */
import type { ChatAgentPorts } from "./agent-ports";
import type { CommandPort, FileSystemPort } from "./types";

/** 标准服务键：与现有 ChatAgentPorts 口一一对应，另补两个纯宿主能力 */
export type AgentServiceKey = "llm" | "fs" | "shell" | "sandbox" | "storage" | "scheduler" | "ui";

/** 扩展服务的最小形状（宿主可自由实现，替换不改引擎） */
export interface SandboxService {
  /** 对一次动作做风险判定；返回值由宿主自定义，引擎按约定读取 */
  decide(input: Record<string, unknown>): Promise<Record<string, unknown>> | Record<string, unknown>;
}

export interface StorageService {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete?(key: string): Promise<void>;
}

export interface SchedulerService {
  /** 延迟执行；返回取消函数 */
  schedule(task: () => void | Promise<void>, delayMs: number): () => void;
}

export interface AgentServiceMap {
  llm: ChatAgentPorts["callLLM"];
  fs: FileSystemPort;
  shell: CommandPort;
  sandbox: SandboxService;
  storage: StorageService;
  scheduler: SchedulerService;
  ui: ChatAgentPorts["postUI"];
}

export type AgentServiceOverrides = Partial<{
  [K in AgentServiceKey]: AgentServiceMap[K];
}>;

export interface ServiceProvider<T> {
  /** provider 名称（用于审计/诊断，缺省 anonymous） */
  name?: string;
  /** 创建实例；缺省直接把 value 当 provider 值 */
  value?: T;
  create?: () => T;
}

interface RegisteredProvider<T> {
  name: string;
  value?: T;
  factory?: () => T;
}

/** 轻量 provider 注册表：按 key 注册、按 key 解析，支持命名 profile 覆盖 */
export class ServiceRegistry<K extends string, M extends Record<K, unknown>> {
  private providers = new Map<K, RegisteredProvider<M[K]>[]>();
  private activeProfile = "default";

  /** 注册 provider（追加到候选列表，最后注册的 default 生效；同名的后者覆盖前者） */
  register(key: K, provider: ServiceProvider<M[K]> | M[K], name = "default"): () => void {
    const normalized: RegisteredProvider<M[K]> =
      provider && typeof provider === "object" && ("create" in provider || "value" in provider)
        ? {
            name,
            value: (provider as ServiceProvider<M[K]>).value,
            factory: (provider as ServiceProvider<M[K]>).create,
          }
        : { name, value: provider as M[K] };
    const list = (this.providers.get(key) ?? []).filter((item) => item.name !== name);
    list.push(normalized);
    this.providers.set(key, list);
    return () => {
      const current = this.providers.get(key);
      if (!current) return;
      this.providers.set(
        key,
        current.filter((item) => item !== normalized),
      );
    };
  }

  has(key: K): boolean {
    const list = this.providers.get(key);
    return Boolean(list && list.length > 0);
  }

  keys(): K[] {
    return [...this.providers.keys()];
  }

  /** 解析当前生效的 provider：优先 activeProfile 命名的 provider，否则名为 default 的，再否则最后一个注册的 */
  resolve(key: K): M[K] | undefined {
    const list = this.providers.get(key);
    if (!list || list.length === 0) return undefined;
    const chosen =
      (this.activeProfile !== "default" ? list.find((item) => item.name === this.activeProfile) : undefined) ??
      list.find((item) => item.name === "default") ??
      list[list.length - 1];
    if (chosen.factory && chosen.value === undefined) {
      chosen.value = chosen.factory();
    }
    return chosen.value;
  }

  /** 切换当前 profile；未配置该 profile 的 key 继续用 default */
  useProfile(name: string | null): void {
    this.activeProfile = name && name.trim() ? name.trim() : "default";
  }

  activeProfileName(): string {
    return this.activeProfile;
  }

  unregister(key: K, name?: string): void {
    if (!name) {
      this.providers.delete(key);
      return;
    }
    const list = this.providers.get(key);
    if (!list) return;
    this.providers.set(
      key,
      list.filter((item) => item.name !== name),
    );
  }
}

export type AgentServiceRegistry = ServiceRegistry<AgentServiceKey, AgentServiceMap>;

/**
 * 从一份 ChatAgentPorts 建默认注册表：现有端口实现原样注册为 default provider。
 * 没有接入的端口不注册（resolve 返回 undefined），避免假装有该能力。
 */
export function createAgentServiceRegistry(
  ports: ChatAgentPorts,
  overrides?: AgentServiceOverrides,
): AgentServiceRegistry {
  const registry: AgentServiceRegistry = new ServiceRegistry<AgentServiceKey, AgentServiceMap>();
  if (ports.callLLM) registry.register("llm", ports.callLLM, "default");
  if (ports.fs) registry.register("fs", ports.fs, "default");
  if (ports.command) registry.register("shell", ports.command, "default");
  if (ports.postUI) registry.register("ui", ports.postUI, "default");
  if (overrides) {
    let hasOverride = false;
    for (const key of Object.keys(overrides) as AgentServiceKey[]) {
      const value = overrides[key];
      if (value !== undefined) {
        registry.register(key, value as AgentServiceMap[typeof key], "profile");
        hasOverride = true;
      }
    }
    if (hasOverride) registry.useProfile("profile");
  }
  return registry;
}

/**
 * 把服务覆盖写回 ChatAgentPorts：这是宿主换 provider 的唯一接线点，调用方不改。
 * 未覆盖的口保持原端口不变。
 */
export function applyServiceOverrides(
  ports: ChatAgentPorts,
  overrides?: AgentServiceOverrides,
): ChatAgentPorts {
  if (!overrides) return ports;
  const next: ChatAgentPorts = { ...ports };
  if (overrides.llm) next.callLLM = overrides.llm;
  if (overrides.fs) next.fs = overrides.fs;
  if (overrides.shell) next.command = overrides.shell;
  if (overrides.ui) next.postUI = overrides.ui;
  return next;
}

/** 命名能力集：按任务/profile 组合 provider（键缺省继承 base ports） */
export interface AgentServiceProfile {
  name: string;
  overrides: AgentServiceOverrides;
}

export function applyServiceProfile(
  ports: ChatAgentPorts,
  profile?: AgentServiceProfile | null,
): ChatAgentPorts {
  return applyServiceOverrides(ports, profile?.overrides);
}