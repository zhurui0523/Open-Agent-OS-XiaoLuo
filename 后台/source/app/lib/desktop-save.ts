/** 桌面端存盘桥：优先落系统下载目录并回报真实路径，浏览器里退化成普通下载 */

export interface SaveFileResult {
  ok: boolean;
  /** 落盘后的绝对路径（浏览器兜底时为空） */
  path?: string;
  error?: string;
  /** 是否走了浏览器下载（不知道具体路径） */
  viaBrowser?: boolean;
}

interface DesktopBridge {
  saveFile?: (payload: { dataUrl: string; fileName: string }) => Promise<{
    ok?: boolean;
    path?: string;
    error?: string;
  }>;
  revealPath?: (payload: { path: string }) => Promise<{ ok?: boolean }>;
  openExternal?: (payload: { url: string }) => Promise<{ ok?: boolean }>;
}

function bridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { xiaoluoDesktop?: DesktopBridge }).xiaoluoDesktop;
}

export function canRevealSavedFile() {
  return typeof bridge()?.revealPath === 'function';
}

export async function saveDataUrlToDisk(dataUrl: string, fileName: string): Promise<SaveFileResult> {
  const desktop = bridge();
  if (desktop?.saveFile) {
    try {
      const result = await desktop.saveFile({ dataUrl, fileName });
      if (result?.ok) return { ok: true, path: result.path };
      if (result?.error) return { ok: false, error: result.error };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '保存失败' };
    }
  }
  try {
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    return { ok: true, viaBrowser: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '下载失败' };
  }
}

export async function revealSavedFile(path: string) {
  const desktop = bridge();
  if (!desktop?.revealPath) return false;
  try {
    const result = await desktop.revealPath({ path });
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

/** 直接用资源管理器打开一个目录（目录本身，而不是在上级里定位） */
export async function openLocalFolder(path: string) {
  const desktop = bridge();
  if (!desktop) return false;
  const normalized = path.replace(/\\/g, "/");
  if (desktop.openExternal) {
    try {
      const result = await desktop.openExternal({
        url: normalized.startsWith("/") ? `file://${normalized}` : `file:///${normalized.replace(/^\/+/, "")}`,
      });
      if (result?.ok) return true;
    } catch {
      // 落到 revealPath
    }
  }
  return revealSavedFile(path);
}
