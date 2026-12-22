/**
 * 目标转化评测：目标 → 交付物 → 验收 → 任务图
 * 用法：npx tsx scripts/goal-contract-eval.mjs [--json]
 */
import { runGoalContractEval } from "../app/lib/goal-contract-eval.ts";

const jsonOnly = process.argv.includes("--json");
const report = runGoalContractEval();
if (jsonOnly) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log("目标转化 · 目标合同评测");
  for (const item of report.results) {
    console.log(`${item.passed ? "✓" : "✗"} ${item.name}`);
    for (const failure of item.failures) console.log(`    - ${failure}`);
  }
  const m = report.metrics;
  console.log(
    `\n用例 ${m.cases} · 通过 ${m.passed} · 交付物覆盖 ${Math.round(m.deliverablesCoverage * 100)}% · 验收映射 ${Math.round(m.acceptanceCoverage * 100)}% · 任务映射 ${Math.round(m.taskCoverage * 100)}% · 可判定 ${Math.round(m.verifiableRate * 100)}% · 空泛过滤 ${m.vagueRejectedCases} 例 · 自动补映射 ${m.mappingRepairedCases} 例`,
  );
  console.log(report.ok ? "结论：全部通过" : "结论：存在失败项");
}
process.exit(report.ok ? 0 : 1);