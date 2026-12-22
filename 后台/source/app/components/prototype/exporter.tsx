import { renderToStaticMarkup } from "react-dom/server";
import type { ProtoDoc } from "./core/types";
import { getTheme, withAccent } from "./core/tokens";
import { PageCanvas } from "./renderer";

/**
 * 静态导出：编辑器与导出共用同一个 Renderer。
 * 好处是「所见」和「所得」永远不会分叉——不用再维护第二套 HTML 拼装逻辑。
 */
function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
}

export function pageToHtml(doc: ProtoDoc, pageIndex: number): string {
  const page = doc.pages[pageIndex] ?? doc.pages[0];
  const theme = withAccent(getTheme(doc.theme), doc.accent);
  const markup = renderToStaticMarkup(<PageCanvas page={page} theme={theme} mode="preview" masters={doc.masters} />);
  const title = `${doc.title} · ${page.name}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${page.width}, initial-scale=1" />
<title>${esc(title)}</title>
<style>
html,body{margin:0;padding:0;background:#EEF0F4}
body{display:flex;justify-content:center;align-items:flex-start;min-height:100vh}
.xl-export{box-shadow:0 14px 44px rgba(17,24,39,.12);margin:24px auto;overflow:hidden}
@media (max-width:${page.width + 48}px){.xl-export{margin:0;box-shadow:none}}
</style>
</head>
<body><div class="xl-export">${markup}</div></body>
</html>`;
}

/** 全部页面导成一个文件：按页序纵向排列，每页带小标题，适合发给别人整体过稿 */
export function docToHtml(doc: ProtoDoc): string {
  const theme = withAccent(getTheme(doc.theme), doc.accent);
  const body = doc.pages
    .map((p) => {
      const markup = renderToStaticMarkup(<PageCanvas page={p} theme={theme} mode="preview" masters={doc.masters} />);
      return `<section class="xl-page"><h2 class="xl-label">${esc(p.name)} <span>${p.width}×${p.height}</span></h2><div class="xl-frame">${markup}</div></section>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(doc.title)} · ${doc.pages.length} 页</title>
<style>
html,body{margin:0;padding:0;background:#EEF0F4;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
body{padding:32px 0 56px}
.xl-page{margin:0 auto 36px;width:max-content}
.xl-label{margin:0 0 10px;font-size:12px;font-weight:600;color:#6B7280;letter-spacing:.02em}
.xl-label span{font-weight:400;color:#9CA3AF;margin-left:6px}
.xl-frame{box-shadow:0 10px 34px rgba(17,24,39,.10);overflow:hidden;border-radius:10px}
@media (max-width:900px){.xl-page{width:100%}.xl-frame{overflow:auto}}
</style>
</head>
<body>${body}</body>
</html>`;
}
