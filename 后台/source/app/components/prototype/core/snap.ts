/** 对齐吸附：拖动时把元素边缘/中线吸到同层兄弟的边缘/中线 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SnapResult {
  x: number;
  y: number;
  /** 竖向参考线（页面 x 坐标） */
  v: number[];
  /** 横向参考线（页面 y 坐标） */
  h: number[];
}

function anchors(start: number, size: number): number[] {
  return [start, start + size / 2, start + size];
}

export function snapBox(box: Box, targets: Box[], threshold = 6): SnapResult {
  let bestV: { diff: number; line: number } | null = null;
  let bestH: { diff: number; line: number } | null = null;

  for (const t of targets) {
    for (const a of anchors(box.x, box.w)) {
      for (const b of anchors(t.x, t.w)) {
        const diff = b - a;
        if (Math.abs(diff) <= threshold && (!bestV || Math.abs(diff) < Math.abs(bestV.diff))) {
          bestV = { diff, line: b };
        }
      }
    }
    for (const a of anchors(box.y, box.h)) {
      for (const b of anchors(t.y, t.h)) {
        const diff = b - a;
        if (Math.abs(diff) <= threshold && (!bestH || Math.abs(diff) < Math.abs(bestH.diff))) {
          bestH = { diff, line: b };
        }
      }
    }
  }

  return {
    x: box.x + (bestV?.diff ?? 0),
    y: box.y + (bestH?.diff ?? 0),
    v: bestV ? [bestV.line] : [],
    h: bestH ? [bestH.line] : [],
  };
}

export function guideTolerance(scale: number): number {
  return Math.max(3, Math.round(6 / Math.max(0.4, scale)));
}
