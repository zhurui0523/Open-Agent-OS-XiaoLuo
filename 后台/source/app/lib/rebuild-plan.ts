import type { IntentPlan, PlanTask } from "../types";
import { rebuildOutputContract } from "./rebuild-contracts";

const REBUILD_PATTERN =
  /(重开发|重建|复刻|重构|移植|重写|从源码|源码重建|开源项目|re-?build|rebuild|clone)/i;
const OPEN_SOURCE_PATTERN =
  /(开源|MIT|Apache|GPL|AGPL|github\.com|gitlab\.com|gitee\.com|仓库|repo|源码|源代码)/i;
const SOURCE_PATTERN =
  /(https?:\/\/|github\.com|gitlab\.com|gitee\.com|\.zip|\.tar|\.7z|\.rar|D:\\|C:\\|源代码|源码|仓库|repo|安装目录|二进制|exe|dmg|app)/i;
const IDEA_PATTERN =
  /(从想法开始|只有想法|没有源码|我有个想法|我的想法|创意是|从零开始|从零做|新做|重新做一个)/i;
const CONCRETE_SOURCE_PATTERN =
  /(https?:\/\/|github\.com\/|gitlab\.com\/|gitee\.com\/|D:\\|C:\\|安装目录|二进制|源码路径|仓库地址|\.zip|\.tar|\.7z|\.rar|\.exe|\.dmg)/i;

export type RebuildSourceMode = "open-source" | "closed-source" | "idea";

export function isRebuildIntent(intent: string) {
  const text = intent.trim();
  if (!text || !REBUILD_PATTERN.test(text)) return false;
  return OPEN_SOURCE_PATTERN.test(text) || SOURCE_PATTERN.test(text) || IDEA_PATTERN.test(text);
}

export function rebuildSourceMode(intent: string): RebuildSourceMode {
  // 具体地址优先；只有模糊说法时，“我有个想法/从想法开始”优先于“GitHub 上那个”。
  if (CONCRETE_SOURCE_PATTERN.test(intent)) {
    return OPEN_SOURCE_PATTERN.test(intent) ? "open-source" : "closed-source";
  }
  if (IDEA_PATTERN.test(intent)) return "idea";
  if (OPEN_SOURCE_PATTERN.test(intent)) return "open-source";
  return "idea";
}

function compactGoal(intent: string) {
  const text = intent.trim().replace(/\s+/g, " ");
  return text.length > 48 ? `${text.slice(0, 48)}…` : text;
}

function stage(
  id: string,
  title: string,
  capability: string,
  duration: string,
  dependsOn: string[],
  parameters: Record<string, unknown>,
  kind: PlanTask["kind"] = "text",
): PlanTask {
  const stageNumber = Number(parameters.pipelineStage);
  return {
    id,
    title,
    capability,
    duration,
    kind,
    dependsOn,
    parameters: {
      ...parameters,
      ...(stageNumber
        ? { outputContract: rebuildOutputContract(stageNumber) }
        : {}),
    },
  };
}

/**
 * 第①条主线的固定七站：每一站都有产物和进入下一站的硬门槛。
 * 计划本身不调用模型；每站执行时才由路由到的 Agent/Skill 生成真实产物。
 */
export function createRebuildPlan(intent: string): IntentPlan {
  const mode = rebuildSourceMode(intent);
  const firstTitle =
    mode === "open-source"
      ? "① 源码取证与功能思维导图"
      : mode === "closed-source"
        ? "① 行为取证与功能思维导图"
        : "① 想法拆解与功能思维导图";

  const modeNote =
    mode === "open-source"
      ? "开源路线：先核对许可证；GPL/AGPL 只读理解、按规格重写，不直接搬代码。"
      : mode === "closed-source"
        ? "闭源路线：只取功能、交互与信息架构；代码、素材、字体、文案原文一律不带入。"
        : "想法路线：先把目标、用户、核心场景与边界拆成可验证的功能树。";

  const tasks = [
    stage(
      "rebuild_01_evidence",
      firstTitle,
      "软件取证与功能结构分析",
      "约 3–6 分钟",
      [],
      {
        pipelineKind: "rebuild",
        pipelineStage: 1,
        sourceMode: mode,
        artifact: "功能树 + 模块图 + 调用/数据流 + 未确认项清单",
        gate: "功能树覆盖核心场景；模块边界与输入输出明确；未确认项必须标注，不得编造。",
        deliverable: "Mermaid 思维导图 + 结构化 Markdown",
      },
    ),
    stage(
      "rebuild_02_prototype",
      "② 可点击原型（页面流与状态机）",
      "交互原型与页面流设计",
      "约 4–8 分钟",
      ["rebuild_01_evidence"],
      {
        pipelineKind: "rebuild",
        pipelineStage: 2,
        sourceMode: mode,
        artifact: "可交互 HTML 静态原型 + 页面流 + 状态机",
        gate: "核心路径可点击；空态、错误态、加载态齐全；不接后端也能演示主流程。",
        deliverable: "单文件 HTML 或本地静态站点",
      },
      "document",
    ),
    stage(
      "rebuild_03_style",
      "③ 风格参考与设计 Token",
      "视觉规格与设计 Token 提取",
      "约 2–4 分钟",
      ["rebuild_02_prototype"],
      {
        pipelineKind: "rebuild",
        pipelineStage: 3,
        sourceMode: mode,
        styleMode: "three-text-options",
        styleOptions: ["1", "2", "3"],
        styleDefault: "1",
        artifact: "三套文字风格方案 + 默认设计 Token + 截图基线",
        gate: "三套风格必须先用文字写清；方案一、二可直接采用；方案三只给自定义模板；选择提示必须含 1/2/3。",
        deliverable: "design-tokens.json + 截图清单",
      },
      "document",
    ),
    stage(
      "rebuild_04_spec",
      "④ 开发文档与验收用例",
      "重建规格书与验收标准编写",
      "约 5–10 分钟",
      ["rebuild_01_evidence", "rebuild_02_prototype", "rebuild_03_style"],
      {
        pipelineKind: "rebuild",
        pipelineStage: 4,
        sourceMode: mode,
        artifact: "接口清单 + 行为用例表 + 截图基线 + 宿主适配契约 + 技术选型 + 局限声明",
        gate: "六项缺一不可；行为用例必须写成“输入→期望输出”的可执行断言；适配契约必须写清程序形态、入口、宿主口映射、权限、结果去向与 SKILL 调用方式。",
        deliverable: "Markdown/DOCX 规格书",
      },
      "document",
    ),
    stage(
      "rebuild_05_code",
      "⑤ AI 重开发（代码与程序包）",
      "AI 代码重开发与程序打包",
      "约 8–15 分钟",
      [
        "rebuild_01_evidence",
        "rebuild_02_prototype",
        "rebuild_03_style",
        "rebuild_04_spec",
      ],
      {
        pipelineKind: "rebuild",
        pipelineStage: 5,
        sourceMode: mode,
        executionMode: "coding-session",
        requiresSpecConfirm: true,
        codeRoot: "rebuild/<canvasId>/05-code",
        artifact: "可运行代码目录（真实落盘）+ 自验收退出码 + 文件清单",
        gate: "按第④站规格用编程会话真实写文件；必须跑测试/构建并留下退出码；不得只回代码块。",
        deliverable: "05-code/ 代码目录 + 05-代码与程序包.md",
      },
      "document",
    ),
    stage(
      "rebuild_06_accept",
      "⑥ 验收：行为用例与截图对比",
      "软件行为验收与截图回归",
      "约 4–8 分钟",
      ["rebuild_05_code"],
      {
        pipelineKind: "rebuild",
        pipelineStage: 6,
        sourceMode: mode,
        artifact: "行为用例通过率 + 截图 diff + 问题清单",
        gate: "行为用例逐条有结果；截图差异有允许偏差说明；失败项不得用“文档已覆盖”代替。",
        deliverable: "验收报告 + 证据归档",
      },
      "document",
    ),
    stage(
      "rebuild_07_adapt",
      "⑦ 适配小逻（SKILL / 画布节点 / 结果去向）",
      "小逻能力封装与节点接线",
      "约 3–6 分钟",
      ["rebuild_06_accept"],
      {
        pipelineKind: "rebuild",
        pipelineStage: 7,
        sourceMode: mode,
        artifact: "SKILL.md + 画布节点接线 + 结果去向声明",
        gate: "对话里一句话可调用；输入输出落点明确；结果按小逻覆盖/另存规则处理。",
        deliverable: "Skill 包 + 画布模板",
      },
      "document",
    ),
  ];

  return {
    goal: `重开发：${compactGoal(intent)}`,
    estimate: "预计 7 个阶段 · 约 29–57 分钟",
    warning: `${modeNote} 第④站验收标准不齐时，不进入第⑤站。`,
    tasks,
  };
}
