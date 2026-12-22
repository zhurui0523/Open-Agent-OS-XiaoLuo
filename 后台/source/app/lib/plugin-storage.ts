/**
 * 插件存储落点：源码 / 运行程序 / 安装包，三处各一个能在资源管理器里打开的目录。
 *
 * 约定（与小逻 OS 数据根一致）：
 *   data/plugins/<packageKey>/source    源码（调试入口，指回真实工程目录）
 *   data/plugins/<packageKey>/build     运行程序（解包后的静态站，由 sha 目录指向）
 *   data/plugins/<packageKey>/versions  安装包（.xlpkg 归档目录）
 *
 * 只给插件用：技能是单个 SKILL.md，没有构建产物。
 */
import path from "node:path";

export interface PluginStoragePaths {
  /** OS 数据根（xiaoluo-server/data） */
  root: string;
  /** 源码目录 */
  source?: string;
  /** 运行程序目录 */
  build?: string;
  /** 安装包目录 */
  artifact?: string;
}

export function pluginStorageRoot() {
  return path.resolve(process.cwd(), "data");
}

export function pluginStoragePaths(input: {
  packageKey?: string | null;
  version?: string | null;
  integritySha256?: string | null;
  workspaceId?: string | null;
  sourceKind?: string;
  sourcePath?: string;
}): PluginStoragePaths {
  const root = pluginStorageRoot();
  const packageKey = (input.packageKey ?? "").trim();
  if (!packageKey) return { root };
  const pluginDir = path.join(root, "plugins", packageKey);
  const sha = (input.integritySha256 ?? "").trim().toLowerCase();
  const workspaceId = (input.workspaceId ?? "").trim();
  const version = (input.version ?? "").trim();
  return {
    root,
    // 源码优先用清单里登记的真实工程目录；没有就落在数据根里的 source（发布时是链接）
    source:
      input.sourceKind === "local-dir" && input.sourcePath
        ? input.sourcePath
        : path.join(pluginDir, "source"),
    ...(sha
      ? { build: path.join(process.cwd(), ".local-data", "prepared-static-packages", sha) }
      : {}),
    ...(workspaceId && version
      ? {
          artifact: path.join(
            process.cwd(),
            "storage",
            "package-artifacts",
            workspaceId,
            packageKey,
            version,
          ),
        }
      : {}),
  };
}
