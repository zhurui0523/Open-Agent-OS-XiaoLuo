/**
 * Design Tokens —— 界面的「好看」来自这里，不来自组件本身。
 * 组件只引用 token，换主题 = 换一组变量，整页立刻变样。
 */

export interface ThemeTokens {
  id: string;
  name: string;
  color: {
    bg: string;
    surface: string;
    surfaceAlt: string;
    border: string;
    borderStrong: string;
    text: string;
    textMuted: string;
    primary: string;
    primaryText: string;
    primarySoft: string;
    success: string;
    warning: string;
    danger: string;
  };
  radius: { sm: number; md: number; lg: number; xl: number; full: number };
  /** 组件里写死的圆角会乘以这个系数：同一套模板换主题，形状立刻不一样 */
  radiusScale?: number;
  /** 按钮圆角：胶囊 / 小圆角 / 直角，各主题自己定 */
  buttonRadius?: string;
  /** 页面底色，可带渐变和纹理（替代纯 bg 色） */
  pageBg?: string;
  /** 全局字距，衬线/杂志风会略松 */
  tracking?: string;
  /** 卡片毛玻璃强度，仅玻璃主题用 */
  cardBlur?: string;
  /** 主题一句话气质，供下拉框和状态栏显示 */
  vibe?: string;
  shadow: { sm: string; md: string; lg: string };
  font: {
    family: string;
    mono: string;
    size: { xs: number; sm: number; md: number; lg: number; xl: number; xxl: number; display: number };
    weight: { regular: number; medium: number; semibold: number; bold: number };
  };
}

export const THEMES: Record<string, ThemeTokens> = {
  apple: {
    id: "apple",
    name: "Apple 风",
    color: {
      bg: "#F5F5F7",
      surface: "#FFFFFF",
      surfaceAlt: "#F2F2F7",
      border: "#E5E5EA",
      borderStrong: "#D1D1D6",
      text: "#1D1D1F",
      textMuted: "#86868B",
      primary: "#0071E3",
      primaryText: "#FFFFFF",
      primarySoft: "#E8F1FD",
      success: "#34C759",
      warning: "#FF9F0A",
      danger: "#FF3B30",
    },
    radius: { sm: 6, md: 10, lg: 16, xl: 22, full: 999 },
    radiusScale: 1.15,
    buttonRadius: "999px",
    pageBg: "radial-gradient(120% 90% at 12% -10%, #FFFFFF 0%, #F5F5F7 46%, #ECECF1 100%)",
    tracking: "-0.01em",
    vibe: "克制留白 · 胶囊按钮 · 软阴影",
    shadow: {
      sm: "0 1px 2px rgba(0,0,0,.06)",
      md: "0 6px 18px rgba(0,0,0,.08)",
      lg: "0 18px 44px rgba(0,0,0,.14)",
    },
    font: {
      family: '-apple-system, "SF Pro Text", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      mono: 'ui-monospace, "SF Mono", Menlo, monospace',
      size: { xs: 12, sm: 13, md: 14, lg: 17, xl: 20, xxl: 28, display: 38 },
      weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
    },
  },
  bytedance: {
    id: "bytedance",
    name: "字节风",
    color: {
      bg: "#F4F6FB",
      surface: "#FFFFFF",
      surfaceAlt: "#F0F2F7",
      border: "#E3E6EE",
      borderStrong: "#CBD1DE",
      text: "#1D2129",
      textMuted: "#86909C",
      primary: "#165DFF",
      primaryText: "#FFFFFF",
      primarySoft: "#E8F0FF",
      success: "#00B42A",
      warning: "#FF7D00",
      danger: "#F53F3F",
    },
    radius: { sm: 4, md: 8, lg: 12, xl: 16, full: 999 },
    radiusScale: 0.8,
    buttonRadius: "8px",
    pageBg: "linear-gradient(180deg, #F7F9FE 0%, #F4F6FB 48%, #EEF1F8 100%)",
    tracking: "0em",
    vibe: "信息密度高 · 蓝色秩序 · 小圆角",
    shadow: {
      sm: "0 2px 6px rgba(29,33,41,.06)",
      md: "0 8px 24px rgba(29,33,41,.10)",
      lg: "0 16px 40px rgba(29,33,41,.14)",
    },
    font: {
      family: '"PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif',
      mono: 'ui-monospace, Menlo, monospace',
      size: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20, xxl: 28, display: 36 },
      weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
    },
  },
  ant: {
    id: "ant",
    name: "Ant 商务",
    color: {
      bg: "#F5F5F5",
      surface: "#FFFFFF",
      surfaceAlt: "#FAFAFA",
      border: "#D9D9D9",
      borderStrong: "#BFBFBF",
      text: "#262626",
      textMuted: "#8C8C8C",
      primary: "#1677FF",
      primaryText: "#FFFFFF",
      primarySoft: "#E6F0FF",
      success: "#52C41A",
      warning: "#FAAD14",
      danger: "#FF4D4F",
    },
    radius: { sm: 4, md: 6, lg: 10, xl: 14, full: 999 },
    radiusScale: 0.55,
    buttonRadius: "4px",
    pageBg: "linear-gradient(180deg, #FAFAFA 0%, #F5F5F5 60%, #EFEFEF 100%)",
    tracking: "0em",
    vibe: "企业后台 · 细描边 · 硬边直角",
    shadow: {
      sm: "0 1px 4px rgba(0,0,0,.06)",
      md: "0 6px 16px rgba(0,0,0,.08)",
      lg: "0 12px 32px rgba(0,0,0,.12)",
    },
    font: {
      family: '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      mono: 'ui-monospace, Menlo, monospace',
      size: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20, xxl: 28, display: 36 },
      weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
    },
  },
  dark: {
    id: "dark",
    name: "暗色科技",
    color: {
      bg: "#0B0E14",
      surface: "#12161F",
      surfaceAlt: "#171C27",
      border: "#232A38",
      borderStrong: "#2F394B",
      text: "#E6E9F0",
      textMuted: "#8B93A7",
      primary: "#3DDC97",
      primaryText: "#04120B",
      primarySoft: "#0E2A20",
      success: "#3DDC97",
      warning: "#F5A524",
      danger: "#F4576B",
    },
    radius: { sm: 4, md: 8, lg: 12, xl: 18, full: 999 },
    radiusScale: 0.65,
    buttonRadius: "6px",
    pageBg: "radial-gradient(90% 70% at 18% 0%, #16233A 0%, #0B0E14 55%, #070A10 100%)",
    tracking: "0.01em",
    vibe: "深色驾驶舱 · 荧光绿 · 聚光渐变",
    shadow: {
      sm: "0 1px 3px rgba(0,0,0,.5)",
      md: "0 8px 24px rgba(0,0,0,.55)",
      lg: "0 18px 48px rgba(0,0,0,.65)",
    },
    font: {
      family: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      mono: 'ui-monospace, "JetBrains Mono", Menlo, monospace',
      size: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20, xxl: 28, display: 36 },
      weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
    },
  },
  mono: {
    id: "mono",
    name: "极简黑白",
    color: {
      bg: "#FAFAFA",
      surface: "#FFFFFF",
      surfaceAlt: "#F4F4F4",
      border: "#D4D4D4",
      borderStrong: "#A3A3A3",
      text: "#0A0A0A",
      textMuted: "#737373",
      primary: "#0A0A0A",
      primaryText: "#FFFFFF",
      primarySoft: "#EFEFEF",
      success: "#16A34A",
      warning: "#CA8A04",
      danger: "#DC2626",
    },
    radius: { sm: 2, md: 4, lg: 8, xl: 12, full: 999 },
    radiusScale: 0.25,
    buttonRadius: "0px",
    pageBg: "repeating-linear-gradient(0deg, rgba(0,0,0,.035) 0 1px, transparent 1px 28px), #FAFAFA",
    tracking: "0.02em",
    vibe: "瑞士网格 · 黑白 · 零圆角",
    shadow: {
      sm: "0 1px 2px rgba(0,0,0,.06)",
      md: "0 4px 14px rgba(0,0,0,.08)",
      lg: "0 14px 36px rgba(0,0,0,.12)",
    },
    font: {
      family: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      mono: 'ui-monospace, Menlo, monospace',
      size: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20, xxl: 28, display: 36 },
      weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
    },
  },
  xiaohongshu: {
    id: "xiaohongshu",
    name: "小红书红",
    color: {
      bg: "#FFF8F8",
      surface: "#FFFFFF",
      surfaceAlt: "#FFF1F2",
      border: "#F5DDE0",
      borderStrong: "#EFC7CC",
      text: "#1F1A1B",
      textMuted: "#8C7A7D",
      primary: "#FF2442",
      primaryText: "#FFFFFF",
      primarySoft: "#FFE8EC",
      success: "#28C76F",
      warning: "#FF9F43",
      danger: "#E8283F",
    },
    radius: { sm: 8, md: 14, lg: 20, xl: 28, full: 999 },
    radiusScale: 1.25,
    buttonRadius: "999px",
    pageBg: "radial-gradient(85% 60% at 100% 0%, #FFE9EE 0%, rgba(255,255,255,0) 60%), linear-gradient(180deg, #FFF9FA 0%, #FFF3F4 100%)",
    tracking: "-0.005em",
    vibe: "内容社区 · 大红主色 · 大圆角胶囊",
    shadow: {
      sm: "0 1px 3px rgba(255,36,66,.08)",
      md: "0 8px 24px rgba(255,36,66,.12)",
      lg: "0 18px 44px rgba(255,36,66,.18)",
    },
    font: {
      family: '"PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif',
      mono: 'ui-monospace, Menlo, monospace',
      size: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20, xxl: 28, display: 36 },
      weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
    },
  },
  glass: {
    id: "glass",
    name: "玻璃拟态",
    color: {
      bg: "#DFE4F7",
      surface: "rgba(255,255,255,.55)",
      surfaceAlt: "rgba(255,255,255,.38)",
      border: "rgba(255,255,255,.62)",
      borderStrong: "rgba(124,92,255,.28)",
      text: "#221C3F",
      textMuted: "#6F6A88",
      primary: "#6C5CE7",
      primaryText: "#FFFFFF",
      primarySoft: "rgba(108,92,231,.14)",
      success: "#22C55E",
      warning: "#F59E0B",
      danger: "#EF4444",
    },
    radius: { sm: 10, md: 16, lg: 24, xl: 32, full: 999 },
    radiusScale: 1.45,
    buttonRadius: "999px",
    cardBlur: "blur(18px)",
    pageBg: "radial-gradient(55% 45% at 8% 4%, rgba(124,92,255,.48) 0%, rgba(124,92,255,0) 60%), radial-gradient(50% 40% at 96% 12%, rgba(0,184,255,.42) 0%, rgba(0,184,255,0) 62%), radial-gradient(60% 50% at 60% 100%, rgba(255,120,200,.34) 0%, rgba(255,120,200,0) 65%), linear-gradient(160deg, #E9EDFF 0%, #DFE4F7 100%)",
    tracking: "-0.01em",
    vibe: "紫蓝流光 · 半透明卡片 · 24px 大圆角",
    shadow: {
      sm: "0 2px 8px rgba(108,92,231,.10)",
      md: "0 14px 40px rgba(108,92,231,.16)",
      lg: "0 28px 70px rgba(108,92,231,.22)",
    },
    font: {
      family: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      mono: 'ui-monospace, Menlo, monospace',
      size: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20, xxl: 28, display: 36 },
      weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
    },
  },
  editorial: {
    id: "editorial",
    name: "杂志纸感",
    color: {
      bg: "#FBF7EE",
      surface: "#FFFDF7",
      surfaceAlt: "#F4EEE1",
      border: "#DED3C0",
      borderStrong: "#C6B79E",
      text: "#1A1712",
      textMuted: "#7A705F",
      primary: "#1A1712",
      primaryText: "#FBF7EE",
      primarySoft: "#EDE3D1",
      success: "#3F6B45",
      warning: "#A9691C",
      danger: "#8E2F2F",
    },
    radius: { sm: 1, md: 2, lg: 4, xl: 6, full: 999 },
    radiusScale: 0.3,
    buttonRadius: "2px",
    pageBg: "radial-gradient(80% 60% at 20% 0%, rgba(255,255,255,.9) 0%, rgba(255,255,255,0) 55%), repeating-linear-gradient(90deg, rgba(120,100,70,.035) 0 1px, transparent 1px 6px), #FBF7EE",
    tracking: "0.015em",
    vibe: "衬线标题 · 米纸底 · 细线分隔",
    shadow: {
      sm: "0 1px 0 rgba(60,48,30,.08)",
      md: "0 6px 0 rgba(60,48,30,.06)",
      lg: "0 14px 30px rgba(60,48,30,.12)",
    },
    font: {
      family: '"Songti SC", "Noto Serif SC", Georgia, "Times New Roman", serif',
      mono: '"Courier New", ui-monospace, monospace',
      size: { xs: 12, sm: 13, md: 14, lg: 17, xl: 22, xxl: 30, display: 42 },
      weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
    },
  },
  cyber: {
    id: "cyber",
    name: "赛博霓虹",
    color: {
      bg: "#05070E",
      surface: "#0A1220",
      surfaceAlt: "#0E1830",
      border: "#1D2C46",
      borderStrong: "#2A4060",
      text: "#DDF6FF",
      textMuted: "#6F8AA6",
      primary: "#00E5FF",
      primaryText: "#001016",
      primarySoft: "rgba(0,229,255,.13)",
      success: "#39FF88",
      warning: "#FFC857",
      danger: "#FF4D8D",
    },
    radius: { sm: 2, md: 4, lg: 8, xl: 12, full: 999 },
    radiusScale: 0.4,
    buttonRadius: "3px",
    pageBg: "linear-gradient(rgba(0,229,255,.055) 1px, transparent 1px) 0 0/40px 40px, linear-gradient(90deg, rgba(0,229,255,.055) 1px, transparent 1px) 0 0/40px 40px, radial-gradient(70% 55% at 15% 0%, rgba(0,140,255,.22) 0%, rgba(0,140,255,0) 60%), radial-gradient(60% 50% at 95% 18%, rgba(255,77,141,.18) 0%, rgba(255,77,141,0) 65%), #05070E",
    tracking: "0.02em",
    vibe: "网格底 · 霓虹青 · 发光描边",
    shadow: {
      sm: "0 0 0 1px rgba(0,229,255,.18), 0 2px 10px rgba(0,229,255,.10)",
      md: "0 0 0 1px rgba(0,229,255,.22), 0 10px 28px rgba(0,120,255,.18)",
      lg: "0 0 0 1px rgba(0,229,255,.28), 0 22px 60px rgba(0,120,255,.28)",
    },
    font: {
      family: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      mono: 'ui-monospace, "JetBrains Mono", Menlo, monospace',
      size: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20, xxl: 28, display: 36 },
      weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
    },
  },
};

export const DEFAULT_THEME = "apple";

export function getTheme(id?: string): ThemeTokens {
  return (id && THEMES[id]) || THEMES[DEFAULT_THEME];
}

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** 主色微调：只覆盖 primary / primarySoft / primaryText，其它 Token 不动 */
export function withAccent(t: ThemeTokens, accent?: string): ThemeTokens {
  if (!accent) return t;
  const rgb = hexToRgb(accent);
  if (!rgb) return t;
  const [r, g, b] = rgb;
  // 亮度 > 0.72 的浅色主色配深字，其余配白字
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const text = lum > 0.72 ? "#111827" : "#FFFFFF";
  return {
    ...t,
    color: {
      ...t.color,
      primary: `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`,
      primaryText: text,
      primarySoft: `rgba(${r}, ${g}, ${b}, 0.13)`,
    },
  };
}

/** 主题 → CSS 变量（挂在页面根节点上，子节点全部引用 var） */export function themeVars(t: ThemeTokens): Record<string, string> {
  const c = t.color;
  return {
    "--xl-bg": c.bg,
    "--xl-page-bg": t.pageBg ?? c.bg,
    "--xl-surface": c.surface,
    "--xl-surface-alt": c.surfaceAlt,
    "--xl-border": c.border,
    "--xl-border-strong": c.borderStrong,
    "--xl-text": c.text,
    "--xl-text-muted": c.textMuted,
    "--xl-primary": c.primary,
    "--xl-primary-text": c.primaryText,
    "--xl-primary-soft": c.primarySoft,
    "--xl-success": c.success,
    "--xl-warning": c.warning,
    "--xl-danger": c.danger,
    "--xl-radius-scale": String(t.radiusScale ?? 1),
    "--xl-btn-radius": t.buttonRadius ?? `${t.radius.md}px`,
    "--xl-card-blur": t.cardBlur ?? "none",
    "--xl-tracking": t.tracking ?? "normal",
    "--xl-r-sm": `${t.radius.sm}px`,
    "--xl-r-md": `${t.radius.md}px`,
    "--xl-r-lg": `${t.radius.lg}px`,
    "--xl-r-xl": `${t.radius.xl}px`,
    "--xl-r-full": `${t.radius.full}px`,
    "--xl-shadow-sm": t.shadow.sm,
    "--xl-shadow-md": t.shadow.md,
    "--xl-shadow-lg": t.shadow.lg,
    "--xl-font": t.font.family,
    "--xl-mono": t.font.mono,
    "--xl-fs-xs": `${t.font.size.xs}px`,
    "--xl-fs-sm": `${t.font.size.sm}px`,
    "--xl-fs-md": `${t.font.size.md}px`,
    "--xl-fs-lg": `${t.font.size.lg}px`,
    "--xl-fs-xl": `${t.font.size.xl}px`,
    "--xl-fs-xxl": `${t.font.size.xxl}px`,
    "--xl-fs-display": `${t.font.size.display}px`,
  };
}
