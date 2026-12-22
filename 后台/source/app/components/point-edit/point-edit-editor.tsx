/** Controlled PointEdit editor. All edits stay local until onSave is called. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ZoomIn, ZoomOut } from 'lucide-react';
import type {
  ImageAnnotation,
  ImageAnnotationLayer,
  ImageAnnotationTool,
} from './point-edit-types';
import {
  IMAGE_ANNOTATION_LAYER_VERSION,
  resizeImageAnnotationLayer,
} from './point-edit-types';
import PointEditToolbar from './point-edit-toolbar';
import { ANNOTATE_COLORS } from './point-edit-constants';
import PointEditCanvas from './point-edit-canvas';
import { setDesktopFullscreen } from '../../lib/desktop-window';

export interface PointEditEditorProps {
  isOpen: boolean;
  imageUrl: string;
  initialAnnotationLayer?: ImageAnnotationLayer;
  onClose: () => void;
  onSave: (layer: ImageAnnotationLayer) => void;
  theme?: 'light' | 'dark' | 'inherit';
}

interface AnnotationHistory {
  past: ImageAnnotation[][];
  present: ImageAnnotation[];
  future: ImageAnnotation[][];
}

const HISTORY_LIMIT = 50;

function createHistory(annotations: ImageAnnotation[]): AnnotationHistory {
  return { past: [], present: annotations, future: [] };
}

function pushHistory(history: AnnotationHistory, annotations: ImageAnnotation[]): AnnotationHistory {
  if (history.present === annotations) return history;
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: annotations,
    future: [],
  };
}

function undoHistory(history: AnnotationHistory): AnnotationHistory {
  const previous = history.past.at(-1);
  if (!previous) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

function redoHistory(history: AnnotationHistory): AnnotationHistory {
  const next = history.future[0];
  if (!next) return history;
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: next,
    future: history.future.slice(1),
  };
}

export default function PointEditEditor({
  isOpen,
  imageUrl,
  initialAnnotationLayer,
  onClose,
  onSave,
  theme = 'inherit',
}: PointEditEditorProps) {
  const initializedImageRef = useRef(false);
  const [activeTool, setActiveTool] = useState<ImageAnnotationTool>('select');
  const [selectedColor, setSelectedColor] = useState<string>(ANNOTATE_COLORS[0]);
  const [selectedStrokeWidth, setSelectedStrokeWidth] = useState(4);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(100);
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);
  const [history, setHistory] = useState<AnnotationHistory>(() => (
    createHistory(initialAnnotationLayer?.annotations ?? [])
  ));

  const handleImageSizeChange = useCallback((size: { width: number; height: number }) => {
    setImageSize(size);
    if (initializedImageRef.current) return;
    initializedImageRef.current = true;
    const annotations = initialAnnotationLayer
      ? resizeImageAnnotationLayer(initialAnnotationLayer, size.width, size.height).annotations
      : [];
    setHistory(createHistory(annotations));
  }, [initialAnnotationLayer]);

  const handleAnnotationsChange = useCallback((annotations: ImageAnnotation[]) => {
    setHistory((current) => pushHistory(current, annotations));
    setSelectedId((current) => (
      current && !annotations.some((annotation) => annotation.id === current) ? null : current
    ));
  }, []);

  const handleUndo = useCallback(() => {
    setHistory(undoHistory);
    setSelectedId(null);
  }, []);

  const handleRedo = useCallback(() => {
    setHistory(redoHistory);
    setSelectedId(null);
  }, []);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedId) return;
    setHistory((current) => pushHistory(
      current,
      current.present.filter((annotation) => annotation.id !== selectedId),
    ));
    setSelectedId(null);
  }, [selectedId]);

  const handleColorChange = useCallback((color: string) => {
    setSelectedColor(color);
    if (!selectedId) return;
    setHistory((current) => {
      const next = current.present.map((annotation) => (
        annotation.id === selectedId ? { ...annotation, color } : annotation
      ));
      return pushHistory(current, next);
    });
  }, [selectedId]);

  const handleSave = useCallback(() => {
    if (!imageSize) return;
    onSave({
      version: IMAGE_ANNOTATION_LAYER_VERSION,
      width: imageSize.width,
      height: imageSize.height,
      annotations: history.present,
    });
  }, [history.present, imageSize, onSave]);

  const zoomIn = useCallback(() => setZoom((current) => Math.min(250, current + 25)), []);
  const zoomOut = useCallback(() => setZoom((current) => Math.max(50, current - 25)), []);
  const resetZoom = useCallback(() => setZoom(100), []);

  // 标注器是整屏沉浸编辑：打开时把窗口切成系统全屏（右上角那三个窗口按钮随之消失），
  // 关闭 / Esc / 保存退出时还原窗口（2026-12-06 用户要求）
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return undefined;
    void setDesktopFullscreen(true);
    return () => {
      void setDesktopFullscreen(false);
    };
  }, [isOpen]);

  // 滚轮缩放：以鼠标位置为锚点，滚上放大、滚下缩小（50%–250%）
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const wheelAccumRef = useRef(0);

  useEffect(() => {
    if (!isOpen) return undefined;
    const overlay = overlayRef.current;
    if (!overlay) return undefined;

    const handleWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.point-edit-toolbar-dock')) return;
      if (target?.closest('.point-edit-text-editor')) return;
      event.preventDefault();
      event.stopPropagation();

      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 320 : 1;
      wheelAccumRef.current += event.deltaY * unit;
      if (Math.abs(wheelAccumRef.current) < 24) return;
      const direction = wheelAccumRef.current > 0 ? -1 : 1;
      wheelAccumRef.current = 0;

      const stage = overlay.querySelector<HTMLElement>('.point-edit-stage');
      const viewport = overlay.querySelector<HTMLElement>('.point-edit-viewport');
      const before = viewport?.getBoundingClientRect();
      const anchorX = before ? (event.clientX - before.left) / before.width : 0.5;
      const anchorY = before ? (event.clientY - before.top) / before.height : 0.5;

      setZoom((current) => {
        const next = Math.min(250, Math.max(50, current + direction * 10));
        if (next === current) return current;
        if (stage && before) {
          requestAnimationFrame(() => {
            const after = viewport?.getBoundingClientRect();
            if (!after) return;
            stage.scrollLeft += after.left + anchorX * after.width - event.clientX;
            stage.scrollTop += after.top + anchorY * after.height - event.clientY;
          });
        }
        return next;
      });
    };

    overlay.addEventListener('wheel', handleWheel, { passive: false });
    return () => overlay.removeEventListener('wheel', handleWheel);
  }, [isOpen]);

  // 放大后平移：按住空格拖拽，或直接中键拖拽
  const spaceRef = useRef(false);
  const panRef = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleSpaceDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (event.code === 'Space') spaceRef.current = true;
    };
    const handleSpaceUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceRef.current = false;
    };
    window.addEventListener('keydown', handleSpaceDown);
    window.addEventListener('keyup', handleSpaceUp);
    return () => {
      spaceRef.current = false;
      window.removeEventListener('keydown', handleSpaceDown);
      window.removeEventListener('keyup', handleSpaceUp);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const overlay = overlayRef.current;
    const stage = overlay?.querySelector<HTMLElement>('.point-edit-stage');
    if (!stage) return undefined;

    const handlePanStart = (event: PointerEvent) => {
      if (event.button !== 1 && !spaceRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      panRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: stage.scrollLeft,
        top: stage.scrollTop,
      };
      try {
        stage.setPointerCapture(event.pointerId);
      } catch {
        /* 合成事件没有真实指针，忽略 */
      }
      stage.classList.add('is-panning');
    };
    const handlePanMove = (event: PointerEvent) => {
      const pan = panRef.current;
      if (!pan || pan.pointerId !== event.pointerId) return;
      event.preventDefault();
      stage.scrollLeft = pan.left - (event.clientX - pan.x);
      stage.scrollTop = pan.top - (event.clientY - pan.y);
    };
    const handlePanEnd = (event: PointerEvent) => {
      const pan = panRef.current;
      if (!pan || pan.pointerId !== event.pointerId) return;
      panRef.current = null;
      stage.classList.remove('is-panning');
      try {
        if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
      } catch {
        /* 忽略 */
      }
    };

    stage.addEventListener('pointerdown', handlePanStart, true);
    stage.addEventListener('pointermove', handlePanMove, true);
    stage.addEventListener('pointerup', handlePanEnd, true);
    stage.addEventListener('pointercancel', handlePanEnd, true);
    return () => {
      stage.classList.remove('is-panning');
      stage.removeEventListener('pointerdown', handlePanStart, true);
      stage.removeEventListener('pointermove', handlePanMove, true);
      stage.removeEventListener('pointerup', handlePanEnd, true);
      stage.removeEventListener('pointercancel', handlePanEnd, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditingText = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';
      if (isEditingText) return;

      const commandKey = event.ctrlKey || event.metaKey;
      if (commandKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (commandKey && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        handleRedo();
        return;
      }

      switch (event.key.toLowerCase()) {
        case 'escape':
          onClose();
          break;
        case 'delete':
        case 'backspace':
          event.preventDefault();
          handleDeleteSelected();
          break;
        case 'v':
          setActiveTool('select');
          break;
        case 'r':
          setActiveTool('rectangle');
          break;
        case 'b':
          setActiveTool('brush');
          break;
        case 'a':
          setActiveTool('arrow');
          break;
        case 'm':
          setActiveTool('marker');
          break;
        case 't':
          setActiveTool('text');
          break;
        case 'e':
          setActiveTool('eraser');
          break;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleDeleteSelected, handleRedo, handleUndo, isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div
      ref={overlayRef}
      className="point-edit-overlay"
      data-theme={theme === 'inherit' ? undefined : theme}
      // 弹层内的指针手势只属于标注画布：拦住向画布舞台冒泡，避免选中框/平移抢占指针
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <PointEditCanvas
        imageSrc={imageUrl}
        annotations={history.present}
        activeTool={activeTool}
        selectedColor={selectedColor}
        selectedStrokeWidth={selectedStrokeWidth}
        selectedId={selectedId}
        zoom={zoom}
        onAnnotationsChange={handleAnnotationsChange}
        onSelectedIdChange={setSelectedId}
        onImageSizeChange={handleImageSizeChange}
      />

      <div className="point-edit-toolbar-dock">
        <PointEditToolbar
          activeTool={activeTool}
          activeColor={selectedColor}
          strokeWidth={selectedStrokeWidth}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          onCancel={onClose}
          onSave={handleSave}
          onToolChange={setActiveTool}
          onColorChange={handleColorChange}
          onStrokeWidthChange={setSelectedStrokeWidth}
          onUndo={handleUndo}
          onRedo={handleRedo}
        />

        <div className="point-edit-zoom-controls" aria-label="标注画布缩放">
          <button
            type="button"
            className="point-edit-zoom-btn"
            data-tooltip="缩小"
            aria-label="缩小"
            onClick={zoomOut}
            disabled={zoom <= 50}
          >
            <ZoomOut size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="point-edit-zoom-value"
            data-tooltip="重置缩放 · 滚轮可缩放"
            aria-label="重置缩放"
            onClick={resetZoom}
          >
            {zoom}%
          </button>
          <button
            type="button"
            className="point-edit-zoom-btn"
            data-tooltip="放大"
            aria-label="放大"
            onClick={zoomIn}
            disabled={zoom >= 250}
          >
            <ZoomIn size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
