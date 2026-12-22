"use client";

import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { VideoPlayer } from "./video-player";
import PointEditEditor from "./point-edit/point-edit-editor";
import type { ImageAnnotationLayer } from "./point-edit/point-edit-types";
import { composeAnnotatedImage } from "./point-edit/compose-annotated-image";
import { canRevealSavedFile, revealSavedFile, saveDataUrlToDisk } from "../lib/desktop-save";

interface MediaViewerProps {
  url: string;
  kind: "image" | "video";
  title: string;
  onClose: () => void;
  /** 保留入参兼容旧调用：标注图已改为直接下载到本地并提示路径 */
  onSaveAnnotated?: (file: File) => Promise<void> | void;
}

interface SaveToast {
  text: string;
  path?: string;
}

function safeFileName(name: string) {
  const base = name
    .replace(/\s*放大预览\s*$/, "")
    .replace(/\.[a-z0-9]{2,5}$/i, "");
  return base.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60) || "标注";
}

// 图片放大 = 直接进 PointEdit 标注画布（底部就是那排工具，保存 / 取消都在里面，
// 没有中间那层「标注 + ×」按钮）；视频放大仍是普通播放预览，用右上角 × 关闭。
export function MediaViewer({ url, kind, title, onClose }: MediaViewerProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<SaveToast | null>(null);
  const toastTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  const flashToast = useCallback((next: SaveToast, ttl = 7000) => {
    setToast(next);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), ttl);
  }, []);

  const handleSaveAnnotation = useCallback(
    async (layer: ImageAnnotationLayer) => {
      setBusy(true);
      setError("");
      try {
        const dataUrl = await composeAnnotatedImage(url, layer);
        const fileName = `${safeFileName(title)}-标注.png`;
        // 关的是「下载」按钮的差：存到本地并告诉用户落在哪，不再往画布上生成节点
        const saved = await saveDataUrlToDisk(dataUrl, fileName);
        if (!saved.ok) {
          setError(saved.error ?? "保存失败");
          return;
        }
        flashToast(
          saved.path
            ? { text: "已保存到 ", path: saved.path }
            : { text: "已开始下载，请到浏览器默认下载目录查看" },
        );
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "标注图导出失败");
      } finally {
        setBusy(false);
      }
    },
    [flashToast, title, url],
  );

  useEffect(() => {
    if (kind !== "video") return undefined;
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [kind, onClose]);

  if (kind === "image") {
    return createPortal(
      <>
        <PointEditEditor
          isOpen
          imageUrl={url}
          onClose={onClose}
          onSave={(layer) => {
            void handleSaveAnnotation(layer);
          }}
        />
        {(busy || error) && (
          <span className="point-edit-toast">{busy ? "正在生成标注图…" : `导出失败：${error}`}</span>
        )}
        {toast ? (
          <div className="point-edit-save-toast" role="status">
            <span className="point-edit-save-toast-text">
              {toast.text}
              {toast.path ? <b>{toast.path}</b> : null}
            </span>
            {toast.path && canRevealSavedFile() ? (
              <button
                type="button"
                className="point-edit-save-toast-action"
                onClick={() => {
                  void revealSavedFile(toast.path as string);
                }}
              >
                打开文件夹
              </button>
            ) : null}
          </div>
        ) : null}
      </>,
      document.body,
    );
  }

  return createPortal(
    <div
      className="media-viewer-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
      // Portal synthetic events bubble through the React tree (NodeCard -> canvas-stage),
      // so pointer input on this overlay must be stopped here, otherwise dragging the
      // zoomed image would pan the canvas underneath.
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onPointerCancel={(event) => event.stopPropagation()}
    >
      <div onClick={(event) => event.stopPropagation()}>
        <VideoPlayer src={url} autoPlay title={title} />
      </div>
      <button
        type="button"
        className="media-viewer-close"
        aria-label="关闭放大预览"
        title="关闭"
        onClick={onClose}
      >
        <X size={18} />
      </button>
    </div>,
    document.body,
  );
}
