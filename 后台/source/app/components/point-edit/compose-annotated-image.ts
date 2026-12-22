import type { ImageAnnotationLayer } from "./point-edit-types";
import { renderImageAnnotationLayerToDataUrl } from "./annotation-layer-export";

/**
 * 把原图与标注层合成为一张 PNG（dataUrl）。
 * 原图走同源 /api/v2/files/content，不会被跨域污染，可安全 toDataURL。
 */
export function composeAnnotatedImage(
  imageSrc: string,
  layer: ImageAnnotationLayer,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const base = new Image();
    base.decoding = "async";
    base.onload = () => {
      let canvas: HTMLCanvasElement;
      let context: CanvasRenderingContext2D | null;
      try {
        canvas = document.createElement("canvas");
        canvas.width = layer.width;
        canvas.height = layer.height;
        context = canvas.getContext("2d");
        if (!context) throw new Error("无法创建画布上下文");
        context.drawImage(base, 0, 0, layer.width, layer.height);
      } catch (error) {
        reject(error instanceof Error ? error : new Error("原图绘制失败"));
        return;
      }
      const drawOverlayAndFinish = () => {
        try {
          resolve(canvas.toDataURL("image/png"));
        } catch {
          reject(new Error("图片跨域，无法导出标注图"));
        }
      };
      if (layer.annotations.length === 0) {
        drawOverlayAndFinish();
        return;
      }
      const overlay = new Image();
      overlay.onload = () => {
        context?.drawImage(overlay, 0, 0, layer.width, layer.height);
        drawOverlayAndFinish();
      };
      overlay.onerror = () => reject(new Error("标注层合成失败"));
      overlay.src = renderImageAnnotationLayerToDataUrl(layer);
    };
    base.onerror = () => reject(new Error("原图加载失败"));
    base.src = imageSrc;
  });
}

/** data:URL → File。Electron 里 CSP 的 connect-src 会拦 fetch(data:)，这里手工解码。 */
export function dataUrlToFile(dataUrl: string, fileName: string, mimeType = "image/png"): File {
  const [, payload = ""] = dataUrl.split(",");
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new File([bytes], fileName, { type: mimeType });
}

/** 用 <a download> 把 dataUrl 落盘，文件名由调用方给全。 */
export function downloadDataUrl(dataUrl: string, fileName: string) {
  const anchor = document.createElement("a");
  anchor.href = dataUrl;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}
