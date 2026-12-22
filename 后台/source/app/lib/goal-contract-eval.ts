/**
 * 目标转化评测：批量检查「目标 → 交付物 → 验收 → 任务图」的转化质量。
 * 指标：交付物覆盖率、验收映射率、任务映射率、验收可判定率、空泛验收过滤数、自动补齐映射数。
 */
import { normalizeIntentPlan } from "./intent-analysis";

export interface GoalContractEvalInput {
  name: string;
  goal: string;
  fallbackGoal?: string;
  deliverables?: string[];
  constraints?: string[];
  acceptance?: unknown[];
  tasks?: unknown[];
  slots?: unknown[];
}

export interface GoalContractEvalCaseResult {
  name: string;
  passed: boolean;
  failures: string[];
  deliverables: number;
  acceptance: number;
  tasks: number;
  deliverableCoverage: number;
  acceptanceCoverage: number;
  taskCoverage: number;
  verifiableRate: number;
  vagueRejected: boolean;
  mappingRepaired: boolean;
}

export interface GoalContractEvalMetrics {
  cases: number;
  passed: number;
  deliverablesCoverage: number;
  acceptanceCoverage: number;
  taskCoverage: number;
  verifiableRate: number;
  vagueRejectedCases: number;
  mappingRepairedCases: number;
}

const task = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  capability: "标准文本生成",
  kind: "text",
  dependsOn: [],
  ...extra,
});

export const GOAL_CONTRACT_EVAL_CASES: GoalContractEvalInput[] = [
  {
    name: "完整输出：显式映射与可判定验收",
    goal: "制作 30 秒竖版品牌宣传视频",
    fallbackGoal: "做一条 30 秒竖版宣传视频",
    deliverables: ["30 秒竖版成片 MP4"],
    constraints: ["30秒", "竖版"],
    acceptance: [
      { id: "a1", text: "成片时长在 28–32 秒之间", kind: "format" },
      { id: "a2", text: "画幅为 9:16 竖版且分辨率不低于 1080x1920", kind: "format" },
    ],
    tasks: [
      task("t1", "撰写 30 秒视频脚本", { deliverableRefs: [1], acceptanceRefs: ["a1"] }),
      task("t2", "生成并剪辑竖版视频", {
        capability: "标准视频生成",
        kind: "video",
        dependsOn: ["t1"],
        deliverableRefs: [1],
        acceptanceRefs: ["a1", "a2"],
      }),
    ],
  },
  {
    name: "模型漏写映射：自动补齐任务→交付物/验收",
    goal: "为新品制作一套电商主图与详情页",
    fallbackGoal: "做新品电商素材",
    deliverables: ["5 张电商主图", "1 份详情页长图"],
    acceptance: [
      { id: "a1", text: "主图共 5 张且尺寸为 800x800", kind: "format" },
      { id: "a2", text: "详情页长图包含卖点、参数、售后 3 个板块", kind: "content" },
    ],
    tasks: [
      task("t1", "提炼新品卖点文案", { deliverableRefs: [1] }),
      task("t2", "生成电商主图", { capability: "标准图像生成", kind: "image", dependsOn: ["t1"] }),
      task("t3", "生成长图详情页", { capability: "标准图像生成", kind: "image", dependsOn: ["t1"] }),
    ],
  },
  {
    name: "空泛验收：过滤质量高/有创意并补可判定标准",
    goal: "制作一张活动海报",
    fallbackGoal: "做海报",
    deliverables: ["活动海报 PNG"],
    acceptance: [
      { text: "质量高", kind: "content" },
      { text: "有创意", kind: "content" },
      { text: "效果好", kind: "content" },
    ],
    tasks: [task("t1", "生成活动海报", { capability: "标准图像生成", kind: "image" })],
  },
  {
    name: "缺交付物：按任务自动合成并覆盖验收",
    goal: "写一份竞品调研报告",
    fallbackGoal: "做竞品调研",
    deliverables: [],
    acceptance: [{ id: "a1", text: "报告包含至少 3 个竞品且每个竞品有价格对比", kind: "content" }],
    tasks: [
      task("t1", "收集竞品资料"),
      task("t2", "撰写竞品调研报告", { dependsOn: ["t1"] }),
    ],
  },
  {
    name: "缺验收：按任务与目标合成可核对验收",
    goal: "制作一条 60 秒横版宣传视频",
    fallbackGoal: "做视频",
    deliverables: ["60 秒横版成片"],
    constraints: ["60秒", "16:9"],
    acceptance: [],
    tasks: [
      task("t1", "撰写宣传片脚本"),
      task("t2", "生成 60 秒横版视频", {
        capability: "标准视频生成",
        kind: "video",
        dependsOn: ["t1"],
      }),
    ],
  },
  {
    name: "无效引用：忽略越界交付物序号与不存在的验收 id",
    goal: "做一套活动物料",
    fallbackGoal: "做活动物料",
    deliverables: ["主视觉海报", "朋友圈九宫格"],
    acceptance: [{ id: "a1", text: "海报为竖版且包含活动时间", kind: "format" }],
    tasks: [
      task("t1", "制作主视觉海报", {
        capability: "标准图像生成",
        kind: "image",
        deliverableRefs: [99, -1],
        acceptanceRefs: ["ghost"],
      }),
      task("t2", "制作九宫格配图", {
        capability: "标准图像生成",
        kind: "image",
        deliverableRefs: [2],
      }),
    ],
  },
  {
    name: "交付物缺验收覆盖：为未覆盖交付物自动补验收",
    goal: "制作海报并上线落地页",
    fallbackGoal: "做海报和落地页",
    deliverables: ["品牌海报 PNG", "活动落地页 HTML"],
    acceptance: [{ id: "a1", text: "海报尺寸为 1080x1920", kind: "format" }],
    tasks: [
      task("t1", "制作品牌海报", { capability: "标准图像生成", kind: "image", deliverableRefs: [1] }),
      task("t2", "开发活动落地页", { capability: "标准 HTML 生成", kind: "text", deliverableRefs: [2], dependsOn: ["t1"] }),
    ],
  },
  {
    name: "缺验收但有交付物：合成可核对验收并补映射",
    goal: "整理一份产品发布计划",
    fallbackGoal: "做产品发布计划",
    deliverables: ["产品发布计划文档"],
    acceptance: [],
    tasks: [
      task("t1", "梳理发布节奏"),
      task("t2", "输出发布计划文档", { dependsOn: ["t1"] }),
    ],
  },
];

function validateCase(
  input: GoalContractEvalInput,
  plan: ReturnType<typeof normalizeIntentPlan>,
): string[] {
  const failures: string[] = [];
  const contract = plan.goalContract;
  if (!contract) failures.push("缺少 goalContract 校验结果");
  if (!plan.deliverables?.length) failures.push("没有交付物");
  if (!plan.acceptance?.length) failures.push("没有验收标准");
  if (!plan.tasks.length) failures.push("没有任务");
  const deliverables = plan.deliverables ?? [];
  const acceptance = plan.acceptance ?? [];
  for (const index of deliverables.map((_, i) => i + 1)) {
    if (!plan.tasks.some((item) => item.deliverableRefs?.includes(index))) {
      failures.push(`交付物 ${index} 未被任何任务覆盖`);
    }
  }
  for (const item of acceptance) {
    if (!plan.tasks.some((taskItem) => taskItem.acceptanceRefs?.includes(item.id))) {
      failures.push(`验收 ${item.id} 未被任何任务承接`);
    }
    if (/(质量高|效果好|有创意|好看|精美|优质|吸引人)/.test(item.text)) {
      if (!item.id.startsWith("auto_") && !/包含|至少|尺寸|时长|分辨率|共/.test(item.text)) {
        failures.push(`验收仍为空泛标准：${item.text}`);
      }
    }
  }
  if (!contract || contract.deliverableCoverage < 1) failures.push("交付物覆盖率不足 100%");
  if (!contract || contract.acceptanceCoverage < 1) failures.push("验收映射率不足 100%");
  if (!contract || contract.taskCoverage < 1) failures.push("任务映射率不足 100%");
  if (contract && contract.verifiableRate < 1) failures.push("验收可判定率不足 100%");
  if (input.acceptance?.some((item) => typeof item === "object" && item && /质量高|效果好|有创意/.test(String((item as { text?: string }).text ?? "")))) {
    const issues = contract?.issues ?? [];
    if (!issues.some((issue) => issue.includes("过滤"))) {
      failures.push("空泛验收过滤未记录到 issues");
    }
  }
  return failures;
}

export function runGoalContractEval(
  cases: GoalContractEvalInput[] = GOAL_CONTRACT_EVAL_CASES,
) {
  const results: GoalContractEvalCaseResult[] = [];
  for (const input of cases) {
    let plan: ReturnType<typeof normalizeIntentPlan>;
    let failures: string[] = [];
    try {
      plan = normalizeIntentPlan(
        {
          interaction: "execute",
          confidence: 0.9,
          goal: input.goal,
          deliverables: input.deliverables ?? [],
          constraints: input.constraints ?? [],
          acceptance: input.acceptance ?? [],
          tasks: input.tasks ?? [],
          slots: input.slots ?? [],
        },
        input.fallbackGoal ?? input.goal,
      );
      failures = validateCase(input, plan);
    } catch (error) {
      failures = [error instanceof Error ? error.message : "计划规范化失败"];
      plan = null as unknown as ReturnType<typeof normalizeIntentPlan>;
    }
    const issues = plan?.goalContract?.issues ?? [];
    const vagueRejected = issues.some((issue) => issue.includes("过滤"));
    const mappingRepaired = issues.some((issue) => issue.includes("自动补齐映射"));
    results.push({
      name: input.name,
      passed: failures.length === 0,
      failures,
      deliverables: plan?.deliverables?.length ?? 0,
      acceptance: plan?.acceptance?.length ?? 0,
      tasks: plan?.tasks?.length ?? 0,
      deliverableCoverage: plan?.goalContract?.deliverableCoverage ?? 0,
      acceptanceCoverage: plan?.goalContract?.acceptanceCoverage ?? 0,
      taskCoverage: plan?.goalContract?.taskCoverage ?? 0,
      verifiableRate: plan?.goalContract?.verifiableRate ?? 0,
      vagueRejected,
      mappingRepaired,
    });
  }
  const average = (values: number[]) =>
    values.length
      ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100
      : 0;
  const metrics: GoalContractEvalMetrics = {
    cases: results.length,
    passed: results.filter((item) => item.passed).length,
    deliverablesCoverage: average(results.map((item) => item.deliverableCoverage)),
    acceptanceCoverage: average(results.map((item) => item.acceptanceCoverage)),
    taskCoverage: average(results.map((item) => item.taskCoverage)),
    verifiableRate: average(results.map((item) => item.verifiableRate)),
    vagueRejectedCases: results.filter((item) => item.vagueRejected).length,
    mappingRepairedCases: results.filter((item) => item.mappingRepaired).length,
  };
  return {
    ok: results.every((item) => item.passed),
    metrics,
    results,
  };
}