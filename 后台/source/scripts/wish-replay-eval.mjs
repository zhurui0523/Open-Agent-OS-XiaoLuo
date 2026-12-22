/**
 * 愿望理解真实多轮对话回放评测
 *
 * 用法：
 *   npx tsx scripts/wish-replay-eval.mjs             # 跑内置 5 个多轮场景
 *   npx tsx scripts/wish-replay-eval.mjs xxx.json    # 追加录制导出的对话回放 JSON 数组
 *   npx tsx scripts/wish-replay-eval.mjs --json      # 仅输出 JSON 报告
 */
import { readFile } from "node:fs/promises";
import { BUILTIN_REPLAY_SCENARIOS, runReplaySuite } from "../app/lib/wish-replay.ts";

const args = process.argv.slice(2);
const jsonOnly = args.includes("--json");
const fileArgs = args.filter((arg) => arg !== "--json");
let scenarios = [...BUILTIN_REPLAY_SCENARIOS];
for (const file of fileArgs) {
  const parsed = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`回放文件 ${file} 必须是场景数组`);
  scenarios = scenarios.concat(parsed);
}

const report = runReplaySuite(scenarios);
if (jsonOnly) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log("愿望理解 · 真实多轮对话回放评测");
  for (const item of report.results) {
    console.log(`${item.passed ? "✓" : "✗"} ${item.name}`);
    for (const failure of item.failures) console.log(`    - ${failure}`);
  }
  const m = report.metrics;
  console.log(
    `\n场景 ${m.scenarios} · 轮次 ${m.turns} · 生成计划 ${m.plans} · 澄清追问 ${m.clarifications} · 冲突确认 ${m.conflictQuestions} · 续聊修改 ${m.revisions} · 偏好继承 ${m.preferenceInherited} · 注入会话记忆 ${m.memoryInjectedTurns}`,
  );
  console.log(report.ok ? "结论：全部通过" : "结论：存在失败项");
}
process.exit(report.ok ? 0 : 1);