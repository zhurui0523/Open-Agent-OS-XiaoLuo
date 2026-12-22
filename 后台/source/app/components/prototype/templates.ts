import type { ProtoDoc, ProtoNode, NodeStyle, LayoutSpec } from "./core/types";
import { REGISTRY, createNode } from "./registry";
import { ASSETS, defaultImageSrc } from "./core/assets";

/** 模板 = 布局 + 组件 + Token 成套打包。从模板起步再微调，比从空白搭快一个量级。 */

function n(
  type: string,
  opts: {
    props?: Record<string, any>;
    style?: NodeStyle;
    layout?: LayoutSpec;
    children?: ProtoNode[];
    name?: string;
    bp?: ProtoNode["bp"];
  } = {},
): ProtoNode {
  const base = createNode(type);
  return {
    ...base,
    name: opts.name,
    props: { ...base.props, ...(opts.props ?? {}) },
    style: { ...(base.style ?? {}), ...(opts.style ?? {}) },
    layout: { ...(base.layout ?? {}), ...(opts.layout ?? {}) },
    children: opts.children ?? base.children,
    bp: opts.bp,
  };
}

function loginPage(): ProtoNode {
  return n("frame", {
    name: "登录页",
    style: { bg: "bg", padding: 0, gap: 0 },
    layout: { mode: "stack", direction: "column", align: "stretch" },
    children: [
      n("stack", {
        style: { heightMode: "fill", padding: 24 },
        layout: { mode: "stack", direction: "row", align: "center", justify: "center" },
        children: [
          n("card", {
            style: { widthMode: "fixed", width: 420, padding: 36, gap: 18, radius: 20, shadow: "lg" },
            bp: {
              tablet: { style: { width: 380, padding: 32 } },
              mobile: { style: { width: 328, padding: 24, gap: 14, radius: 16 } },
            },
            children: [
              n("stack", {
                layout: { mode: "stack", direction: "row", align: "center" },
                style: { gap: 10 },
                children: [
                  n("avatar", { props: { name: "逻", size: 28 } }),
                  n("text", { props: { text: "小逻 Agent OS" }, style: { fontSize: 13, fontWeight: 600, color: "textMuted" } }),
                ],
              }),
              n("heading", { props: { text: "欢迎回来" }, style: { fontSize: 28, fontWeight: 700, lineHeight: 1.2 } }),
              n("text", { props: { text: "登录后继续你的工作台、能力库与原型工坊。" }, style: { fontSize: 13, color: "textMuted", lineHeight: 1.6 } }),
              n("input", { props: { label: "邮箱", placeholder: "you@xiaoluo.ai", inputType: "email" } }),
              n("input", { props: { label: "密码", placeholder: "至少 8 位", inputType: "password" } }),
              n("button", { props: { label: "登录", variant: "primary", size: "lg", full: true } }),
              n("stack", {
                layout: { mode: "stack", direction: "row", align: "center", justify: "center" },
                style: { gap: 4 },
                children: [
                  n("text", { props: { text: "还没有账号？" }, style: { fontSize: 13, color: "textMuted" } }),
                  n("text", { props: { text: "立即注册" }, style: { fontSize: 13, color: "primary", fontWeight: 600 } }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

function settingsPage(): ProtoNode {
  return n("frame", {
    name: "设置页",
    style: { bg: "bg", padding: 32, gap: 20 },
    bp: { mobile: { style: { padding: 16, gap: 14 } } },
    children: [
      n("stack", {
        layout: { mode: "stack", direction: "row", align: "center", justify: "between" },
        style: { gap: 16 },
        children: [
          n("stack", {
            style: { gap: 4 },
            layout: { mode: "stack", direction: "column" },
            children: [
              n("heading", { props: { text: "设置" }, style: { fontSize: 24, fontWeight: 700 } }),
              n("text", { props: { text: "管理账号、权限与通知偏好" }, style: { fontSize: 13, color: "textMuted" } }),
            ],
          }),
          n("button", { props: { label: "保存", variant: "secondary" } }),
        ],
      }),
      n("tabs", { props: { items: "通用,账号,通知,安全", active: 0 } }),
      n("card", {
        style: { padding: 0, gap: 0, radius: 16 },
        children: [
          n("listRow", { props: { title: "外观主题", subtitle: "跟随系统 / 浅色 / 深色" }, style: { paddingX: 20 } }),
          n("listRow", { props: { title: "语言", subtitle: "简体中文" }, style: { paddingX: 20 } }),
          n("listRow", { props: { title: "工作区", subtitle: "小逻 Agent OS · 默认工作区" }, style: { paddingX: 20 } }),
          n("listRow", { props: { title: "数据与存储", subtitle: "本地保存，云端同步开启" }, style: { paddingX: 20, borderWidth: 0 } }),
        ],
      }),
      n("card", {
        style: { gap: 14 },
        children: [
          n("text", { props: { text: "通知偏好" }, style: { fontSize: 15, fontWeight: 600 } }),
          n("switch", { props: { label: "任务完成提醒", on: true } }),
          n("divider", {}),
          n("switch", { props: { label: "原型协作邀请", on: false } }),
        ],
      }),
    ],
  });
}

function dashboardPage(): ProtoNode {
  return n("frame", {
    name: "数据看板",
    style: { bg: "bg", padding: 28, gap: 20 },
    bp: { mobile: { style: { padding: 16, gap: 14 } } },
    children: [
      n("navbar", {
        style: { radius: 16, borderWidth: 1, borderSide: "all" },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 10 },
            children: [
              n("avatar", { props: { name: "逻", size: 30 } }),
              n("text", { props: { text: "小逻工作台" }, style: { fontSize: 15, fontWeight: 600 } }),
            ],
          }),
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 8 },
            children: [
              n("text", { props: { text: "搜索" }, style: { fontSize: 13, color: "textMuted" } }),
              n("icon", { props: { name: "search", size: 18 } }),
              n("avatar", { props: { name: "哲", size: 30 } }),
            ],
          }),
        ],
      }),
      n("grid", {
        layout: { mode: "grid", columns: 3 },
        style: { gap: 16 },
        bp: { tablet: { layout: { columns: 2 } }, mobile: { layout: { columns: 1 } } },
        children: [
          n("stat", { props: { label: "本周新增原型", value: "48", delta: "+18.2%" } }),
          n("stat", { props: { label: "团队活跃成员", value: "12", delta: "+2" } }),
          n("stat", { props: { label: "平均交付时长", value: "3.2h", delta: "-21%" } }),
        ],
      }),
      n("card", {
        style: { gap: 14 },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center", justify: "between" },
            children: [
              n("text", { props: { text: "最近的原型" }, style: { fontSize: 15, fontWeight: 600 } }),
              n("tag", { props: { text: "共 8 个", tone: "soft" } }),
            ],
          }),
          n("table", {}),
        ],
      }),
    ],
  });
}

/* ------------------------------------------------------------ 整页模板（7 套） */

function profilePage(): ProtoNode {
  return n("frame", {
    name: "个人中心",
    style: { bg: "bg", padding: 28, gap: 20 },
    bp: { mobile: { style: { padding: 16, gap: 14 } } },
    children: [
      n("navbar", {
        style: { radius: 16, borderWidth: 1, borderSide: "all" },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 10 },
            children: [
              n("avatar", { props: { name: "逻", size: 30 } }),
              n("text", { props: { text: "小逻工作台" }, style: { fontSize: 15, fontWeight: 600 } }),
            ],
          }),
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 8 },
            children: [
              n("icon", { props: { name: "search", size: 18 } }),
              n("button", { props: { label: "编辑资料", variant: "secondary", size: "sm" } }),
            ],
          }),
        ],
      }),
      n("card", {
        style: { padding: 24, gap: 18 },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 18 },
            children: [
              n("avatar", { props: { name: "哲", size: 64 } }),
              n("stack", {
                layout: { mode: "stack", direction: "column" },
                style: { gap: 6 },
                children: [
                  n("text", { props: { text: "阿哲" }, style: { fontSize: 22, fontWeight: 700 } }),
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
      n("grid", {
        layout: { mode: "grid", columns: 3 },
        style: { gap: 16 },
        bp: { mobile: { layout: { columns: 1 } } },
        children: [
          n("stat", { props: { label: "本月原型", value: "18", delta: "+6" } }),
          n("stat", { props: { label: "协作任务", value: "42", delta: "+9" } }),
          n("stat", { props: { label: "平均交付", value: "3.1h", delta: "-12%" } }),
        ],
      }),
      n("tabs", { props: { items: "概览,动态,收藏", active: 0 } }),
      n("card", {
        style: { padding: 0, gap: 0 },
        children: [
          n("listRow", { props: { title: "小逻原型工坊", subtitle: "今天 14:20 更新" }, style: { paddingX: 20 } }),
          n("listRow", { props: { title: "能力库改版", subtitle: "昨天 09:10 更新" }, style: { paddingX: 20 } }),
          n("listRow", { props: { title: "数据看板 V2", subtitle: "12 月 10 日" }, style: { paddingX: 20, borderWidth: 0 } }),
        ],
      }),
    ],
  });
}

function listPage(): ProtoNode {
  return n("frame", {
    name: "列表页",
    style: { bg: "bg", padding: 28, gap: 18 },
    bp: { mobile: { style: { padding: 16, gap: 14 } } },
    children: [
      n("stack", {
        layout: { mode: "stack", direction: "row", align: "center", justify: "between" },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "column" },
            style: { gap: 4 },
            children: [
              n("text", { props: { text: "原型项目" }, style: { fontSize: 20, fontWeight: 700 } }),
              n("text", { props: { text: "共 128 个原型 · 本周新增 6 个" }, style: { fontSize: 12.5, color: "textMuted" } }),
            ],
          }),
          n("button", { props: { label: "新建原型", variant: "primary", size: "sm" } }),
        ],
      }),
      n("stack", {
        layout: { mode: "stack", direction: "row", align: "center" },
        style: { gap: 10 },
        bp: { mobile: { style: { gap: 8 } } },
        children: [
          n("input", { props: { placeholder: "搜索项目名或负责人" }, style: { widthMode: "fixed", width: 280 } }),
          n("select", { props: { value: "全部状态", options: "全部状态,草稿,评审中,已发布" }, style: { widthMode: "fixed", width: 130 } }),
          n("select", { props: { value: "全部负责人", options: "全部负责人,阿哲,小林,小周" }, style: { widthMode: "fixed", width: 150 } }),
          n("button", { props: { label: "查询", variant: "secondary", size: "sm" } }),
        ],
      }),
      n("card", {
        style: { padding: 0, gap: 0 },
        children: [
          n("table", {
            props: {
              columns: "名称,负责人,状态,更新时间",
              rows:
                "小逻原型工坊,阿哲,进行中,今天 14:20\n" +
                "能力库改版,小雨,已上线,昨天 09:10\n" +
                "数据看板 V2,小周,评审中,12 月 11 日\n" +
                "定价页文案,阿哲,草稿,12 月 10 日\n" +
                "导出与部署,小林,已上线,12 月 09 日\n" +
                "移动端信息流,小周,进行中,12 月 08 日",
            },
          }),
        ],
      }),
      n("stack", {
        layout: { mode: "stack", direction: "row", align: "center", justify: "between" },
        children: [
          n("text", { props: { text: "第 1–10 条，共 128 条" }, style: { fontSize: 12.5, color: "textMuted" } }),
          n("pagination", { props: { pages: 5, current: 1 } }),
        ],
      }),
    ],
  });
}

function detailPage(): ProtoNode {
  return n("frame", {
    name: "详情页",
    style: { bg: "bg", padding: 28, gap: 18 },
    bp: { mobile: { style: { padding: 16, gap: 14 } } },
    children: [
      n("breadcrumb", { props: { items: "工作台,原型,小逻原型工坊" } }),
      n("stack", {
        layout: { mode: "stack", direction: "row", align: "start", justify: "between" },
        style: { gap: 12 },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "column" },
            style: { gap: 8 },
            children: [
              n("text", { props: { text: "小逻原型工坊 · 可视化拖拽引擎" }, style: { fontSize: 22, fontWeight: 700 } }),
              n("stack", {
                layout: { mode: "stack", direction: "row" },
                style: { gap: 8 },
                children: [
                  n("tag", { props: { text: "已发布", tone: "success" } }),
                  n("tag", { props: { text: "v3 引擎", tone: "soft" } }),
                  n("tag", { props: { text: "5 人协作", tone: "soft" } }),
                ],
              }),
            ],
          }),
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 8 },
            children: [
              n("button", { props: { label: "编辑", variant: "secondary", size: "sm" } }),
              n("button", { props: { label: "分享", variant: "primary", size: "sm" } }),
            ],
          }),
        ],
      }),
      n("card", {
        style: { gap: 12 },
        children: [
          n("steps", { props: { items: "需求,设计,开发,验收", active: 2 } }),
          n("divider", {}),
          n("text", {
            props: {
              text: "把旧版的扁平 block 编辑器换成 Scene Graph 之后，容器可以嵌套，样式走 Token，同一套渲染器既能给编辑器用，也能直出静态页。",
            },
            style: { fontSize: 13.5, color: "textMuted", lineHeight: 1.75 },
          }),
        ],
      }),
      n("grid", {
        layout: { mode: "grid", columns: 3 },
        style: { gap: 16 },
        bp: { mobile: { layout: { columns: 1 } } },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "column", colSpan: 2 },
            style: { gap: 16 },
            bp: { mobile: { layout: { colSpan: 1 } } },
            children: [
              n("card", {
                style: { gap: 12 },
                children: [
                  n("text", { props: { text: "需求说明" }, style: { fontSize: 15, fontWeight: 600 } }),
                  n("text", {
                    props: { text: "支持拖拽落点、四边内边距手柄、吸附对齐，并能在桌面 / 平板 / 手机三档断点分别编辑。" },
                    style: { fontSize: 13, color: "textMuted", lineHeight: 1.7 },
                  }),
                ],
              }),
              n("card", {
                style: { padding: 0, gap: 0 },
                children: [
                  n("listRow", { props: { title: "阿哲 更新了首页布局", subtitle: "10 分钟前" }, style: { paddingX: 20 } }),
                  n("listRow", { props: { title: "小林 补充了移动端断点", subtitle: "1 小时前" }, style: { paddingX: 20 } }),
                  n("listRow", { props: { title: "小周 导出了 HTML", subtitle: "昨天 18:30" }, style: { paddingX: 20, borderWidth: 0 } }),
                ],
              }),
            ],
          }),
          n("card", {
            style: { gap: 10 },
            children: [
              n("text", { props: { text: "属性" }, style: { fontSize: 15, fontWeight: 600 } }),
              n("listRow", { props: { title: "类型", subtitle: "内部工具" }, style: { borderWidth: 0, padding: 0 } }),
              n("listRow", { props: { title: "版本", subtitle: "v3 · 2026.12" }, style: { borderWidth: 0, padding: 0 } }),
              n("listRow", { props: { title: "存储", subtitle: "prototypes/*/prototype.json" }, style: { borderWidth: 0, padding: 0 } }),
              n("listRow", { props: { title: "主题", subtitle: "Apple / 字节 / Ant" }, style: { borderWidth: 0, padding: 0 } }),
            ],
          }),
        ],
      }),
    ],
  });
}

function pricingPage(): ProtoNode {
  const plan = (name: string, price: string, feats: string[], variant: string, tagText: string, tagTone: string) =>
    n("card", {
      style: { padding: 24, gap: 14, radius: 18 },
      children: [
        n("stack", {
          layout: { mode: "stack", direction: "row", align: "center", justify: "between" },
          children: [
            n("text", { props: { text: name }, style: { fontSize: 15, fontWeight: 600 } }),
            n("tag", { props: { text: tagText, tone: tagTone } }),
          ],
        }),
        n("stack", {
          layout: { mode: "stack", direction: "row", align: "end" },
          style: { gap: 6 },
          children: [
            n("text", { props: { text: price }, style: { fontSize: 30, fontWeight: 700 } }),
            n("text", { props: { text: "/ 月" }, style: { fontSize: 12, color: "textMuted" } }),
          ],
        }),
        n("divider", {}),
        n("stack", {
          layout: { mode: "stack", direction: "column" },
          style: { gap: 9 },
          children: feats.map((f) =>
            n("text", { props: { text: `·  ${f}` }, style: { fontSize: 13, color: "textMuted", lineHeight: 1.5 } }),
          ),
        }),
        n("button", { props: { label: variant === "primary" ? "立即升级" : "选择方案", variant: variant, size: "md", full: true } }),
      ],
    });
  return n("frame", {
    name: "定价页",
    style: { bg: "bg", padding: 40, gap: 26 },
    bp: { mobile: { style: { padding: 16, gap: 16 } } },
    children: [
      n("stack", {
        layout: { mode: "stack", direction: "column", align: "center", justify: "center" },
        style: { gap: 10 },
        children: [
          n("tag", { props: { text: "按席位计费 · 随时可退", tone: "primary" } }),
          n("text", { props: { text: "选择适合你的方案" }, style: { fontSize: 28, fontWeight: 700 } }),
          n("text", {
            props: { text: "从个人创作者到十人团队，同一套引擎，不同的协作强度。" },
            style: { fontSize: 13.5, color: "textMuted" },
          }),
        ],
      }),
      n("grid", {
        layout: { mode: "grid", columns: 3 },
        style: { gap: 18 },
        bp: { mobile: { layout: { columns: 1 } } },
        children: [
          plan("基础版", "¥0", ["3 个原型", "本地保存", "JSON 导出", "社区支持"], "secondary", "免费", "soft"),
          plan("专业版", "¥199", ["不限原型", "三档断点", "HTML 导出", "5 人协作"], "primary", "推荐", "primary"),
          plan("团队版", "¥899", ["不限原型与席位", "母版与组件库", "权限与审计", "专属支持"], "secondary", "团队", "soft"),
        ],
      }),
    ],
  });
}

function landingPage(): ProtoNode {
  return n("frame", {
    name: "落地页",
    style: { bg: "bg", padding: 0, gap: 0 },
    children: [
      n("navbar", {
        style: { paddingX: 32, paddingY: 18 },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 10 },
            children: [
              n("avatar", { props: { name: "逻", size: 28 } }),
              n("text", { props: { text: "小逻" }, style: { fontSize: 15, fontWeight: 700 } }),
            ],
          }),
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 26 },
            children: [
              n("text", { props: { text: "产品" }, style: { fontSize: 13, color: "textMuted" } }),
              n("text", { props: { text: "模板" }, style: { fontSize: 13, color: "textMuted" } }),
              n("text", { props: { text: "定价" }, style: { fontSize: 13, color: "textMuted" } }),
              n("button", { props: { label: "开始使用", variant: "primary", size: "sm" } }),
            ],
          }),
        ],
      }),
      n("frame", {
        style: { padding: 40, gap: 14, bg: "surface" },
        bp: { mobile: { style: { padding: 24, gap: 14 } } },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "column", align: "center" },
            style: { gap: 12 },
            children: [
              n("tag", { props: { text: "内测中", tone: "primary" } }),
              n("text", { props: { text: "拖一拖，就有能交付的界面" }, style: { fontSize: 34, fontWeight: 700 } }),
              n("text", {
                props: { text: "不是画假图。节点树、真实布局、三档断点、静态导出，全都在这个编辑器里。" },
                style: { fontSize: 14, color: "textMuted", lineHeight: 1.6 },
              }),
              n("stack", {
                layout: { mode: "stack", direction: "row", align: "center", justify: "center" },
                style: { gap: 12 },
                children: [
                  n("button", { props: { label: "免费开始", variant: "primary", size: "md" } }),
                  n("button", { props: { label: "看 3 分钟演示", variant: "ghost", size: "md" } }),
                ],
              }),
            ],
          }),
          n("image", { style: { height: 212, radius: 16 }, props: { src: defaultImageSrc, caption: "编辑器中拖拽布局" } }),
        ],
      }),
      n("frame", {
        style: { padding: 24, gap: 14 },
        children: [
          n("grid", {
            layout: { mode: "grid", columns: 3 },
            style: { gap: 16 },
            bp: { mobile: { layout: { columns: 1 } } },
            children: [
              n("card", {
                style: { gap: 10 },
                children: [
                  n("icon", { props: { name: "layers", size: 22 } }),
                  n("text", { props: { text: "容器可嵌套" }, style: { fontSize: 15, fontWeight: 600 } }),
                  n("text", { props: { text: "横向、纵向、栅格三种排法，容器套容器不塌陷。" }, style: { fontSize: 13, color: "textMuted", lineHeight: 1.6 } }),
                ],
              }),
              n("card", {
                style: { gap: 10 },
                children: [
                  n("icon", { props: { name: "monitor", size: 22 } }),
                  n("text", { props: { text: "三档断点" }, style: { fontSize: 15, fontWeight: 600 } }),
                  n("text", { props: { text: "桌面 / 平板 / 手机分别编辑，覆盖只写差异。" }, style: { fontSize: 13, color: "textMuted", lineHeight: 1.6 } }),
                ],
              }),
              n("card", {
                style: { gap: 10 },
                children: [
                  n("icon", { props: { name: "code", size: 22 } }),
                  n("text", { props: { text: "一键导出" }, style: { fontSize: 15, fontWeight: 600 } }),
                  n("text", { props: { text: "同一套渲染器直出静态 HTML，交给前端再细化。" }, style: { fontSize: 13, color: "textMuted", lineHeight: 1.6 } }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

function chatPage(): ProtoNode {
  return n("frame", {
    name: "对话页",
    style: { bg: "bg", padding: 0, gap: 0 },
    children: [
      n("stack", {
        layout: { mode: "stack", direction: "row", align: "stretch" },
        style: { heightMode: "fill", gap: 0 },
        children: [
          n("sidebar", {
            children: [
              n("stack", {
                layout: { mode: "stack", direction: "row", align: "center" },
                style: { gap: 8 },
                children: [
                  n("avatar", { props: { name: "逻", size: 28 } }),
                  n("text", { props: { text: "小逻会话" }, style: { fontSize: 14, fontWeight: 600 } }),
                ],
              }),
              n("spacer", { style: { height: 8 } }),
              n("button", { props: { label: "新建会话", variant: "primary", size: "sm", full: true } }),
              n("listRow", { props: { title: "原型工坊改版", subtitle: "刚刚", active: true } }),
              n("listRow", { props: { title: "能力库接入", subtitle: "昨天" } }),
              n("listRow", { props: { title: "定价页文案", subtitle: "12 月 11 日" } }),
              n("listRow", { props: { title: "导出与部署", subtitle: "12 月 09 日" } }),
            ],
          }),
          n("stack", {
            layout: { mode: "stack", direction: "column" },
            style: { grow: 1, padding: 20, gap: 12 },
            children: [
              n("stack", {
                layout: { mode: "stack", direction: "row", align: "center", justify: "between" },
                children: [
                  n("text", { props: { text: "原型工坊改版" }, style: { fontSize: 16, fontWeight: 600 } }),
                  n("tag", { props: { text: "协作中", tone: "success" } }),
                ],
              }),
              n("divider", {}),
              n("stack", {
                layout: { mode: "stack", direction: "row", align: "start", justify: "start" },
                children: [
                  n("card", {
                    style: { bg: "surfaceAlt", gap: 6, padding: 14, widthMode: "fixed", width: 420, borderWidth: 0, shadow: "none" },
                    children: [
                      n("text", { props: { text: "阿哲" }, style: { fontSize: 12, color: "textMuted" } }),
                      n("text", {
                        props: { text: "登录页的按钮圆角我改成 10 了，和卡片一致。" },
                        style: { fontSize: 13.5, lineHeight: 1.6 },
                      }),
                    ],
                  }),
                ],
              }),
              n("stack", {
                layout: { mode: "stack", direction: "row", align: "start", justify: "end" },
                children: [
                  n("card", {
                    style: { gap: 6, padding: 14, widthMode: "fixed", width: 440, borderWidth: 1, borderColor: "primarySoft", bg: "surface" },
                    children: [
                      n("text", { props: { text: "小逻" }, style: { fontSize: 12, color: "primary" } }),
                      n("text", {
                        props: { text: "已同步到三档断点。手机端我把按钮高度提到 44，方便点。" },
                        style: { fontSize: 13.5, lineHeight: 1.6 },
                      }),
                    ],
                  }),
                ],
              }),
              n("spacer", { style: { grow: 1, height: 8 } }),
              n("stack", {
                layout: { mode: "stack", direction: "row", align: "center" },
                style: { gap: 8 },
                children: [
                  n("input", { props: { placeholder: "输入消息，回车发送" }, style: { grow: 1 } }),
                  n("button", { props: { label: "发送", variant: "primary", size: "sm" } }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

function feedPage(): ProtoNode {
  const card = (title: string, tags: string[], asset: number) =>
    n("card", {
      style: { gap: 10, padding: 12, radius: 14 },
      children: [
        n("image", { style: { height: 142, radius: 10 }, props: { src: ASSETS[asset].src } }),
        n("text", { props: { text: title }, style: { fontSize: 14.5, fontWeight: 600, lineHeight: 1.45 } }),
        n("stack", {
          layout: { mode: "stack", direction: "row", align: "center" },
          style: { gap: 6 },
          children: tags.map((t) => n("tag", { props: { text: t, tone: "soft" } })),
        }),
      ],
    });
  return n("frame", {
    name: "移动端信息流",
    style: { bg: "bg", padding: 14, gap: 12 },
    children: [
      n("stack", {
        layout: { mode: "stack", direction: "row", align: "center", justify: "between" },
        children: [
          n("stack", {
            layout: { mode: "stack", direction: "row", align: "center" },
            style: { gap: 8 },
            children: [
              n("avatar", { props: { name: "逻", size: 28 } }),
              n("text", { props: { text: "发现" }, style: { fontSize: 17, fontWeight: 700 } }),
            ],
          }),
          n("icon", { props: { name: "bell", size: 20 } }),
        ],
      }),
      card("用拖拽重做一个界面需要多久？", ["3 分钟", "零代码"], 1),
      card("三档断点是怎么走的", ["响应式", "实拍"], 2),
      card("从原型到静态页的最后一公里", ["导出", "HTML"], 4),
    ],
  });
}

/** 组件总览：新增组件全部摆一遍，拖拽/主题切换都能直接看效果 */
function galleryPage(): ProtoNode {
  const tile = (label: string, node: ProtoNode) =>
    n("card", {
      style: { padding: 14, gap: 10, borderWidth: 1, borderColor: "border", bg: "surface", radius: 12 },
      children: [n("text", { props: { text: label }, style: { fontSize: 11, color: "textMuted" } }), node],
    });
  return n("frame", {
    name: "组件总览",
    style: { bg: "bg", padding: 28, gap: 16 },
    children: [
      n("stack", {
        layout: { mode: "stack", direction: "column" },
        style: { gap: 4 },
        children: [
          n("heading", { props: { text: "组件总览 · 59 个" }, style: { fontSize: 26, fontWeight: 700 } }),
          n("text", { props: { text: "表单、反馈、媒体、导航、电商五类扩展组件，拖进画布即可改属性。" }, style: { fontSize: 12.5, color: "textMuted" } }),
        ],
      }),
      n("grid", {
        layout: { mode: "grid", columns: 2 },
        style: { gap: 14 },
        children: [
          tile("单选组", n("radio", { props: { label: "通知方式", options: "邮件通知,短信通知,站内信", selected: 0 } })),
          tile("滑杆", n("slider", { props: { label: "预算", value: 62 } })),
          tile("评分", n("rate", { props: { value: 4, text: "4.8 · 128 条评价" } })),
          tile("上传区", n("upload", {})),
          tile("日期选择", n("datePicker", {})),
          tile("搜索框", n("searchBar", { style: { widthMode: "fill" } })),
          tile("分段控件", n("segmented", { props: { options: "周,月,年", active: 1 } })),
          tile("下拉选择", n("dropdown", { style: { widthMode: "fill" } })),
          tile("提示条", n("alert", {})),
          tile("轻提示", n("toast", {})),
          tile("骨架屏", n("skeleton", { props: { rows: 2 } })),
          tile("空状态", n("emptyState", {})),
          tile("时间轴", n("timeline", { props: { items: "提交需求,设计评审,开发完成", active: 1 } })),
          tile("日历", n("calendar", { style: { widthMode: "fill" } })),
          tile("代码块", n("codeBlock", {})),
          tile("引用段", n("quote", {})),
          tile("视频封面", n("video", {})),
          tile("地图卡", n("map", {})),
          tile("轮播图", n("carousel", { props: { height: 170 } })),
          tile("商品卡", n("productCard", { style: { widthMode: "fill" } })),
          tile("价格牌", n("priceTag", {})),
          tile("优惠券", n("coupon", { style: { widthMode: "fill" } })),
          tile("评论", n("comment", {})),
          tile("聊天气泡", n("chatBubble", { props: { side: "left", text: "今晚把首页原型拼完，明早给你看。" } })),
          tile("导航链接", n("navLinks", {})),
          tile("工具条", n("toolbar", { style: { widthMode: "fill" } })),
          tile("页脚", n("footer", {})),
          tile("键值明细", n("keyValue", {})),
        ],
      }),
    ],
  });
}

export interface PageTemplate {
  key: string;
  label: string;
  hint: string;
  width: number;
  height: number;
  build: () => ProtoNode;
}

/** 模板库：左侧「模板」可以直接套到当前页或新开一页 */
export const PAGE_TEMPLATES: PageTemplate[] = [
  { key: "login", label: "登录页", hint: "居中卡片 + 表单", width: 1280, height: 800, build: loginPage },
  { key: "dash", label: "数据看板", hint: "指标 + 表格", width: 1280, height: 800, build: dashboardPage },
  { key: "list", label: "列表页", hint: "筛选 + 表格 + 分页", width: 1280, height: 800, build: listPage },
  { key: "detail", label: "详情页", hint: "步骤 + 双栏", width: 1280, height: 800, build: detailPage },
  { key: "profile", label: "个人中心", hint: "头卡 + 设置项", width: 1280, height: 800, build: profilePage },
  { key: "pricing", label: "定价页", hint: "三档价格", width: 1280, height: 800, build: pricingPage },
  { key: "landing", label: "落地页", hint: "首屏 + 特性", width: 1280, height: 800, build: landingPage },
  { key: "chat", label: "对话页", hint: "消息流 + 输入框", width: 1280, height: 800, build: chatPage },
  { key: "settings", label: "设置页", hint: "分组表单", width: 1280, height: 800, build: settingsPage },
  { key: "feed", label: "移动端信息流", hint: "390×844", width: 390, height: 844, build: feedPage },
  { key: "gallery", label: "组件总览", hint: "59 个组件全展示", width: 1280, height: 2600, build: galleryPage },
];

export function buildDoc(): ProtoDoc {
  return {
    version: 3,
    title: "小逻原型工坊",
    theme: "apple",
    pages: PAGE_TEMPLATES.map((t) => ({
      id: `p_${t.key}`,
      name: t.label,
      width: t.width,
      height: t.height,
      root: t.build(),
    })),
  };
}
