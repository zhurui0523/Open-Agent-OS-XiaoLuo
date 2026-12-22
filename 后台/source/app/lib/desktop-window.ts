/** 桌面窗口能力：标注器这类沉浸视图需要把窗口切系统全屏，右上角的最小化/最大化/关闭随之收起 */

interface DesktopWindowBridge {
  setFullscreen?: (payload: { fullscreen: boolean }) => Promise<{
    ok?: boolean;
    fullscreen?: boolean;
    error?: string;
  }>;
  onWindowReopened?: (listener: () => void) => () => void;
}

function bridge(): DesktopWindowBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { xiaoluoDesktop?: DesktopWindowBridge }).xiaoluoDesktop;
}

export function canSetDesktopFullscreen() {
  return typeof bridge()?.setFullscreen === 'function';
}

export async function setDesktopFullscreen(next: boolean) {
  const desktop = bridge();
  if (typeof desktop?.setFullscreen !== 'function') return false;
  try {
    const result = await desktop.setFullscreen({ fullscreen: Boolean(next) });
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

/**
 * 订阅「从托盘重新打开」。主进程只在 关闭窗口→收进托盘→再次唤起 这条路径上发事件，
 * 所以用户切到别的应用再切回来（窗口被遮挡）不会触发，避免把正在看的页面顶掉。
 */
export function watchDesktopReopen(listener: () => void) {
  const desktop = bridge();
  if (typeof desktop?.onWindowReopened !== 'function') return () => {};
  try {
    return desktop.onWindowReopened(listener);
  } catch {
    return () => {};
  }
}
