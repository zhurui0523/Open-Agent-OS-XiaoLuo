/**
 * 本地图片 → dataURL。原型阶段图片直接内嵌进文档，导出/存档都不用再带附件。
 * 大图先等比缩到 maxSide，再按原类型重新编码，避免 localStorage 被一张图撑爆。
 */

export const MAX_SIDE = 1400;
export const KEEP_RAW_UNDER = 360 * 1024;

export async function readImageFile(file: File, maxSide = MAX_SIDE): Promise<string> {
  const raw = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

  // 小图直接原样内嵌，避免多一次有损编码
  if (file.size <= KEEP_RAW_UNDER) return raw;

  try {
    const img = await loadImage(raw);
    const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
    const w = Math.max(1, Math.round((img.width || 1) * scale));
    const h = Math.max(1, Math.round((img.height || 1) * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return raw;
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL(file.type === "image/png" ? "image/png" : "image/jpeg", 0.85);
  } catch {
    return raw;
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}
