/**
 * 内置图片素材：全部是程序生成的 SVG data URI，不依赖任何外部文件 / 网络。
 * 目的：拖进来的图片节点一上来就是"能看的图"，用户不必先去找素材。
 */

const wrap = (body: string, w = 800, h = 450) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`,
  )}`;

/** 1. 深蓝网格：适合放"数据/科技"类封面 */
const grid = wrap(`
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0B1224"/><stop offset="0.6" stop-color="#132B58"/><stop offset="1" stop-color="#1B4FA8"/>
    </linearGradient>
  </defs>
  <rect width="800" height="450" fill="url(#g)"/>
  <g stroke="#5B8FFF" stroke-opacity="0.35" stroke-width="1">
    ${Array.from({ length: 16 }, (_, i) => `<line x1="${i * 50}" y1="0" x2="${i * 50}" y2="450"/>`).join("")}
    ${Array.from({ length: 10 }, (_, i) => `<line x1="0" y1="${i * 50}" x2="800" y2="${i * 50}"/>`).join("")}
  </g>
  <circle cx="560" cy="150" r="120" fill="#3F7BFF" fill-opacity="0.18"/>
  <circle cx="560" cy="150" r="70" fill="#7FA8FF" fill-opacity="0.16"/>
  <rect x="72" y="300" width="260" height="14" rx="7" fill="#E8F0FF" fill-opacity="0.9"/>
  <rect x="72" y="332" width="170" height="10" rx="5" fill="#E8F0FF" fill-opacity="0.45"/>
`);

/** 2. 青绿光斑：适合"产品/增长"类 */
const mesh = wrap(`
  <defs>
    <radialGradient id="a" cx="0.15" cy="0.2" r="0.9"><stop offset="0" stop-color="#2BE3C0" stop-opacity="0.85"/><stop offset="1" stop-color="#2BE3C0" stop-opacity="0"/></radialGradient>
    <radialGradient id="b" cx="0.85" cy="0.3" r="0.85"><stop offset="0" stop-color="#3F7BFF" stop-opacity="0.8"/><stop offset="1" stop-color="#3F7BFF" stop-opacity="0"/></radialGradient>
    <radialGradient id="c" cx="0.4" cy="0.95" r="0.9"><stop offset="0" stop-color="#8B5CF6" stop-opacity="0.7"/><stop offset="1" stop-color="#8B5CF6" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="800" height="450" fill="#061225"/>
  <rect width="800" height="450" fill="url(#a)"/>
  <rect width="800" height="450" fill="url(#b)"/>
  <rect width="800" height="450" fill="url(#c)"/>
  <g fill="#0A1830" fill-opacity="0.55">
    <rect x="64" y="64" width="672" height="322" rx="20"/>
  </g>
  <g fill="#EAF7FF" fill-opacity="0.85">
    <rect x="96" y="104" width="180" height="12" rx="6"/>
    <rect x="96" y="132" width="120" height="8" rx="4" fill-opacity="0.5"/>
  </g>
`);

/** 3. 暖橙色块：适合"活动/电商"类 */
const blocks = wrap(`
  <defs>
    <linearGradient id="w" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#FFB347"/><stop offset="0.5" stop-color="#FF6B4A"/><stop offset="1" stop-color="#E93A6B"/>
    </linearGradient>
  </defs>
  <rect width="800" height="450" fill="#FFF6F0"/>
  <rect x="0" y="0" width="800" height="450" fill="url(#w)" opacity="0.12"/>
  <rect x="56" y="70" width="300" height="310" rx="18" fill="url(#w)"/>
  <rect x="384" y="70" width="160" height="145" rx="16" fill="#FFC7A8"/>
  <rect x="564" y="70" width="180" height="145" rx="16" fill="#FF8E6E"/>
  <rect x="384" y="235" width="360" height="145" rx="16" fill="#F7D9C8"/>
  <g fill="#FFFFFF" fill-opacity="0.9">
    <rect x="80" y="300" width="180" height="12" rx="6"/>
    <rect x="80" y="326" width="110" height="8" rx="4" fill-opacity="0.5"/>
  </g>
`);

/** 4. 紫蓝点阵：适合"社区/内容"类 */
const dots = wrap(`
  <defs>
    <pattern id="p" width="26" height="26" patternUnits="userSpaceOnUse">
      <circle cx="6" cy="6" r="3" fill="#7C6BFF" fill-opacity="0.55"/>
      <circle cx="19" cy="19" r="2" fill="#A99CFF" fill-opacity="0.35"/>
    </pattern>
  </defs>
  <rect width="800" height="450" fill="#171334"/>
  <rect width="800" height="450" fill="url(#p)"/>
  <rect x="60" y="60" width="680" height="330" rx="22" fill="#0E0B26" fill-opacity="0.78"/>
  <g fill="#D9D3FF">
    <rect x="96" y="96" width="220" height="14" rx="7"/>
    <rect x="96" y="126" width="340" height="9" rx="4" fill-opacity="0.45"/>
    <rect x="96" y="150" width="280" height="9" rx="4" fill-opacity="0.3"/>
  </g>
`);

/** 5. 黑白图纸：适合"设计/作品集" */
const blueprint = wrap(`
  <rect width="800" height="450" fill="#F4F5F7"/>
  <g stroke="#D7DBE3" stroke-width="1">
    ${Array.from({ length: 17 }, (_, i) => `<line x1="${i * 50}" y1="0" x2="${i * 50}" y2="450"/>`).join("")}
    ${Array.from({ length: 10 }, (_, i) => `<line x1="0" y1="${i * 50}" x2="800" y2="${i * 50}"/>`).join("")}
  </g>
  <rect x="70" y="70" width="300" height="310" rx="4" fill="#FFFFFF" stroke="#B9C0CC"/>
  <rect x="400" y="70" width="330" height="150" rx="4" fill="#FFFFFF" stroke="#B9C0CC"/>
  <rect x="400" y="250" width="150" height="130" rx="4" fill="#1F2430"/>
  <rect x="570" y="250" width="160" height="130" rx="4" fill="#FFFFFF" stroke="#B9C0CC"/>
  <g fill="#B9C0CC">
    <rect x="94" y="330" width="160" height="8" rx="4"/>
    <rect x="94" y="350" width="110" height="8" rx="4"/>
  </g>
`);

/** 6. 品牌蓝光束：宽幅封面，适合"Agent / AI"类，默认图 */
const beam = wrap(
  `
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#07101F"/><stop offset="0.55" stop-color="#0D2247"/><stop offset="1" stop-color="#153A78"/>
    </linearGradient>
    <linearGradient id="bm" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#6EA8FF" stop-opacity="0"/>
      <stop offset="0.5" stop-color="#8FC0FF" stop-opacity="0.9"/>
      <stop offset="1" stop-color="#6EA8FF" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#4C8BFF" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#4C8BFF" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1600" height="400" fill="url(#bg)"/>
  <path d="M780 -60 L860 -60 L760 460 L680 460 Z" fill="url(#bm)" opacity="0.75"/>
  <path d="M980 -60 L1030 -60 L950 460 L900 460 Z" fill="url(#bm)" opacity="0.45"/>
  <path d="M560 -60 L590 -60 L520 460 L490 460 Z" fill="url(#bm)" opacity="0.3"/>
  <ellipse cx="800" cy="200" rx="360" ry="180" fill="url(#glow)"/>
  <circle cx="800" cy="200" r="70" fill="#2F6BFF" fill-opacity="0.35"/>
  <circle cx="800" cy="200" r="42" fill="#A9C8FF" fill-opacity="0.4"/>
  <g fill="#E8F0FF">
    <rect x="120" y="168" width="220" height="13" rx="6.5" fill-opacity="0.92"/>
    <rect x="120" y="196" width="150" height="9" rx="4.5" fill-opacity="0.5"/>
    <rect x="120" y="222" width="96" height="26" rx="6" fill-opacity="0.85"/>
  </g>
  <g fill="#CFE0FF" fill-opacity="0.22">
    <rect x="120" y="286" width="1360" height="1"/>
  </g>
  `,
  1600,
  400,
);

export type Asset = { id: string; label: string; src: string };

export const ASSETS: Asset[] = [
  { id: "beam", label: "蓝色光束", src: beam },
  { id: "grid", label: "深蓝网格", src: grid },
  { id: "mesh", label: "青绿光斑", src: mesh },
  { id: "blocks", label: "暖橙色块", src: blocks },
  { id: "dots", label: "紫蓝点阵", src: dots },
  { id: "blueprint", label: "黑白图纸", src: blueprint },
];

export const getAsset = (id: string | undefined) => ASSETS.find((a) => a.id === id);

/** 新拖入的图片节点默认用它，先给一张能看的底图 */
export const defaultImageSrc = beam;
