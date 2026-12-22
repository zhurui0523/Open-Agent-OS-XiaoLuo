import type { ProtoNode, NodeStyle, LayoutSpec } from "./core/types";
import { createNode } from "./registry";

/**
 * 区块库：一整段「已经排版好的界面片段」，点一下就插进当前容器。
 * 和模板（整页）不同，区块是可复用零件，用来快速堆页面。
 */

function n(
  type: string,
  opts: { props?: Record<string, any>; style?: NodeStyle; layout?: LayoutSpec; children?: ProtoNode[]; name?: string } = {},
): ProtoNode {
  const base = createNode(type);
  return {
    ...base,
    name: opts.name,
    props: { ...base.props, ...(opts.props ?? {}) },
    style: { ...(base.style ?? {}), ...(opts.style ?? {}) },
    layout: { ...(base.layout ?? {}), ...(opts.layout ?? {}) },
    children: opts.children ?? base.children,
  };
}

export interface BlockDef {
  id: string;
  label: string;
  hint: string;
  build: () => ProtoNode;
}

export const BLOCKS: BlockDef[] = [
  {
    id: "hero",
    label: "首屏 Hero",
    hint: "大标题 + 双按钮",
    build: () =>
      n("frame", {
        name: "首屏",
        style: { padding: 48, gap: 14, bg: "surface", radius: 18 },
        layout: { mode: "stack", direction: "column", align: "center" },
        children: [
          n("tag", { props: { text: "新版本", tone: "primary" } }),
          n("text", { props: { text: "一句话说清这个产品" }, style: { fontSize: 30, fontWeight: 700 } }),
          n("text", { props: { text: "副标题补一句价值主张，别超过两行。" }, style: { fontSize: 13.5, color: "textMuted" } }),
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center", justify: "center" },
            style: { gap: 12 },
            children: [
              n("button", { props: { label: "免费开始", variant: "primary", size: "md" } }),
              n("button", { props: { label: "看演示", variant: "ghost", size: "md" } }),
            ],
          }),
        ],
      }),
  },
  {
    id: "stats",
    label: "指标三连",
    hint: "3 个 KPI 并排",
    build: () =>
      n("grid", {
        name: "指标三连",
        layout: { mode: "grid", columns: 3 },
        style: { gap: 16 },
        children: [
          n("stat", { props: { label: "本周新增", value: "48", delta: "+18.2%" } }),
          n("stat", { props: { label: "活跃成员", value: "12", delta: "+2" } }),
          n("stat", { props: { label: "平均时长", value: "3.2h", delta: "-21%" } }),
        ],
      }),
  },
  {
    id: "filter",
    label: "筛选栏",
    hint: "搜索 + 两个下拉 + 按钮",
    build: () =>
      n("stack", {
        name: "筛选栏",
        layout: { mode: "stack", direction: "row", align: "center" },
        style: { gap: 10 },
        children: [
          n("input", { props: { placeholder: "搜索标题或负责人" }, style: { widthMode: "fixed", width: 260 } }),
          n("select", { props: { value: "全部状态", options: "全部状态,草稿,进行中,已上线" }, style: { widthMode: "fixed", width: 130 } }),
          n("select", { props: { value: "全部负责人", options: "全部负责人,阿哲,小林,小周" }, style: { widthMode: "fixed", width: 140 } }),
          n("button", { props: { label: "查询", variant: "secondary", size: "sm" } }),
        ],
      }),
  },
  {
    id: "table",
    label: "表格卡片",
    hint: "表头 + 4 行示例",
    build: () =>
      n("card", {
        name: "表格卡片",
        style: { padding: 0, gap: 0 },
        children: [
          n("table", {
            props: {
              columns: "名称,负责人,状态,更新时间",
              rows:
                "小逻原型工坊,阿哲,进行中,今天\n能力库改版,小雨,已上线,昨天\n数据看板 V2,小周,评审中,12 月 11 日\n定价页文案,阿哲,草稿,12 月 10 日",
            },
          }),
        ],
      }),
  },
  {
    id: "pricing",
    label: "三档价格",
    hint: "紧凑版价格卡",
    build: () => {
      const card = (name: string, price: string, feats: string, primary: boolean) =>
        n("card", {
          style: { padding: 22, gap: 12, radius: 18 },
          children: [
            n("text", { props: { text: name }, style: { fontSize: 14, fontWeight: 600 } }),
            n("stack", {
              layout: { mode: "stack", direction: "row", align: "end" },
              style: { gap: 5 },
              children: [
                n("text", { props: { text: price }, style: { fontSize: 26, fontWeight: 700 } }),
                n("text", { props: { text: "/ 月" }, style: { fontSize: 11.5, color: "textMuted" } }),
              ],
            }),
            n("divider", {}),
            n("text", { props: { text: feats }, style: { fontSize: 12.5, color: "textMuted", lineHeight: 1.7 } }),
            n("button", { props: { label: primary ? "立即升级" : "选择", variant: primary ? "primary" : "secondary", size: "sm", full: true } }),
          ],
        });
      return n("grid", {
        name: "三档价格",
        layout: { mode: "grid", columns: 3 },
        style: { gap: 16 },
        children: [
          card("基础版", "¥0", "3 个原型\n本地保存\nJSON 导出", false),
          card("专业版", "¥199", "不限原型\n三档断点\nHTML 导出", true),
          card("团队版", "¥899", "不限席位\n母版组件库\n权限审计", false),
        ],
      });
    },
  },
  {
    id: "profile",
    label: "个人头卡",
    hint: "头像 + 姓名 + 标签",
    build: () =>
      n("card", {
        name: "个人头卡",
        style: { padding: 24, gap: 18 },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 18 },
            children: [
              n("avatar", { props: { name: "哲", size: 60 } }),
              n("stack", {
                layout: { mode: "stack", direction: "column" },
                style: { gap: 6 },
                children: [
                  n("text", { props: { text: "阿哲" }, style: { fontSize: 20, fontWeight: 700 } }),
                  n("text", { props: { text: "产品设计 · 小逻 Agent OS" }, style: { fontSize: 13, color: "textMuted" } }),
                  n("stack", {
                    layout: { mode: "stack", direction: "row" },
                    style: { gap: 8 },
                    children: [
                      n("tag", { props: { text: "负责人", tone: "primary" } }),
                      n("tag", { props: { text: "原型 48", tone: "soft" } }),
                    ],
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
  },
  {
    id: "sidebar",
    label: "侧栏导航",
    hint: "5 个入口，撑满高度",
    build: () =>
      n("sidebar", {
        name: "侧栏导航",
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 8 },
            children: [
              n("avatar", { props: { name: "逻", size: 26 } }),
              n("text", { props: { text: "小逻" }, style: { fontSize: 13.5, fontWeight: 700 } }),
            ],
          }),
          n("divider", {}),
          n("listRow", { props: { title: "工作台", subtitle: "总览", active: true } }),
          n("listRow", { props: { title: "原型", subtitle: "48 个" } }),
          n("listRow", { props: { title: "能力库", subtitle: "12 项" } }),
          n("listRow", { props: { title: "设置", subtitle: "账号与偏好" } }),
        ],
      }),
  },
  {
    id: "empty",
    label: "空状态",
    hint: "图标 + 说明 + 行动按钮",
    build: () =>
      n("frame", {
        name: "空状态",
        style: { padding: 48, gap: 12, bg: "surfaceAlt", radius: 18 },
        layout: { mode: "stack", direction: "column", align: "center" },
        children: [
          n("icon", { props: { name: "layers", size: 34 }, style: { color: "textMuted" } }),
          n("text", { props: { text: "这里还没有内容" }, style: { fontSize: 16, fontWeight: 600 } }),
          n("text", { props: { text: "新建一个，或者从模板里挑一个改。" }, style: { fontSize: 13, color: "textMuted" } }),
          n("button", { props: { label: "新建", variant: "primary", size: "sm" } }),
        ],
      }),
  },
];

export function buildBlock(id: string): ProtoNode | null {
  const def = BLOCKS.find((b) => b.id === id);
  return def ? def.build() : null;
}
