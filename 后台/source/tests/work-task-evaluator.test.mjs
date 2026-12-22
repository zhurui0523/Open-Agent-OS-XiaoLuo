/**
 * 普通工作任务正式 Result Evaluator 验收闭环：
 *  - 合同验收项复用愿望单同款两层判定（确定性 + 独立语义验收）；
 *  - ChatAgent 收尾前过验收闸，未通过带原因注入下一轮返工，最多 2 轮；
 *  - 合同随 turn/start 下发，验收结果随 outcome 回传宿主。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  buildWorkTaskFacts,
  evaluateAcceptanceContract,
  workContractToWishSpec,
} from "../app/lib/result-acceptance.ts";
import { createChatAgent } from "../app/xiaoluo-brain/lib/brain/agent-host.ts";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("普通任务合同映射为愿望单验收项：关键词/长度走确定性检查", async () => {
  const wish = workContractToWishSpec({
    goal: "写一条王老吉文案",
    deliverables: ["文案"],
    constraints: ["禁用词：最便宜"],
    acceptance: ["文案包含「王老吉」", "字数不超过 20 字", "满足约束：禁用词：最便宜"],
    quantTargets: [],
  });
  assert.deepEqual(wish.acceptance.map((item) => item.id), [
    "work_crit_1",
    "work_crit_2",
    "work_crit_3",
  ]);
  assert.equal(wish.acceptance[0].kind, "constraint");
  const facts = buildWorkTaskFacts("王老吉春日限定，清爽好喝", []);
  const result = await evaluateAcceptanceContract({
    wish,
    facts,
    evidence: "文案：王老吉春日限定，清爽好喝",
    subject: "任务",
    verify: async () => '{"overall":"全部通过","results":[]}',
  });
  // 前两条确定性通过；第三条“禁用词”未加引号无法确定性判定 → 语义验收兜底
  assert.equal(result.deterministicCount, 2);
  assert.equal(result.passed, 2);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].via, "model");
});

test("普通任务语义验收：未通过项带原因回传，调用失败按部分验证不阻断", async () => {
  const wish = workContractToWishSpec({
    goal: "写一条夏季文案",
    deliverables: ["文案"],
    constraints: [],
    acceptance: ["整体风格有夏天氛围"],
    quantTargets: [],
  });
  const facts = buildWorkTaskFacts("这是一段普通文案", []);
  const failed = await evaluateAcceptanceContract({
    wish,
    facts,
    evidence: "最终回复：这是一段普通文案",
    subject: "任务",
    verify: async (prompt) => {
      assert.match(prompt, /整体风格有夏天氛围/);
      assert.match(prompt, /最终回复：这是一段普通文案/);
      return '```json\n{"overall":"缺少季节元素","results":[{"id":"work_crit_1","passed":false,"reason":"没有提及夏天"}]}\n```';
    },
  });
  assert.equal(failed.passed, 0);
  assert.equal(failed.failed.length, 1);
  assert.equal(failed.failed[0].reason, "没有提及夏天");
  assert.equal(failed.failed[0].via, "model");

  const unavailable = await evaluateAcceptanceContract({
    wish,
    facts,
    evidence: "最终回复：这是一段普通文案",
    subject: "任务",
    verify: async () => {
      throw new Error("网关超时");
    },
  });
  assert.equal(unavailable.unavailable?.code, "call_failed");
  assert.match(unavailable.unavailable?.message ?? "", /网关超时/);
});

test("ChatAgent 收尾前跑正式验收：未通过自动返工，通过后带评估结果收口", async () => {
  const requests = [];
  const events = [];
  const responses = [
    { content: "春天适合喝点清爽的。", usage: { promptTokens: 10, completionTokens: 5 } },
    { content: "春天适合喝王老吉，清爽好喝。", usage: { promptTokens: 12, completionTokens: 6 } },
  ];
  const ports = {
    callLLM: async (req) => {
      requests.push(req);
      return responses[Math.min(requests.length - 1, responses.length - 1)];
    },
    postUI: (kind, content, meta) => events.push({ kind, content, meta }),
  };
  const agent = createChatAgent({ ports, model: "stub-model", conversationId: "cid-work-eval" });
  const contract = {
    goal: "回答春天适合喝什么",
    deliverables: ["一句推荐"],
    constraints: [],
    acceptance: ["回复包含「王老吉」"],
    quantTargets: [],
  };
  const outcome = await agent.reply("分析一下春天适合喝什么", [], undefined, contract);

  assert.equal(requests.length, 2, "首轮未通过验收 → 自动返工一次再收口");
  assert.equal(requests.every((req) => req.tools.length > 0), true, "验收项确定性可判时不额外调用语义模型");
  const injected = requests[1].messages.some(
    (msg) => msg.role === "system" && String(msg.content).includes("Result Evaluator 验收未通过"),
  );
  assert.equal(injected, true, "未通过原因必须回注下一轮");
  assert.equal(outcome.workEvaluation?.passed, true);
  assert.equal(outcome.workEvaluation?.reworkRounds, 1);
  assert.equal(outcome.workEvaluation?.passedCount, 1);
  const evalEvents = events.filter((event) => event.meta?.tool === "result_evaluator");
  assert.equal(evalEvents.length, 2, "未通过与通过都给出可见验收状态");
  assert.equal(evalEvents.some((event) => event.meta?.ok === false), true);
  assert.equal(evalEvents.some((event) => event.meta?.ok === true), true);
  assert.match(agent.journal.all().map((entry) => entry.note).join("\n"), /Result Evaluator/);
});

test("ChatAgent 验收返工有上限：连续不通过不陷入死循环，返回未通过评估", async () => {
  let calls = 0;
  const ports = {
    callLLM: async () => {
      calls += 1;
      return { content: "不含关键词的答案", usage: { promptTokens: 5, completionTokens: 3 } };
    },
    postUI: () => {},
  };
  const agent = createChatAgent({ ports, model: "stub-model", conversationId: "cid-work-eval-max" });
  const outcome = await agent.reply("分析一下春天适合喝什么", [], undefined, {
    goal: "回答春天适合喝什么",
    deliverables: ["一句推荐"],
    constraints: [],
    acceptance: ["回复包含「王老吉」"],
    quantTargets: [],
  });
  assert.equal(calls, 3, "首次答复 + 两次返工，到上限就收口");
  assert.equal(outcome.workEvaluation?.passed, false);
  assert.equal(outcome.workEvaluation?.reworkRounds, 2);
  assert.equal(outcome.workEvaluation?.failed.length, 1);
});

test("协议与宿主接线：合同随 turn/start 下发，自动续跑继续携带", async () => {
  const [wire, server, host, hook, panel, consoleSource] = await Promise.all([
    source("app/xiaoluo-brain/lib/brain/agent-wire.ts"),
    source("app/xiaoluo-brain/lib/brain/agent-server.ts"),
    source("app/xiaoluo-brain/lib/brain/agent-host.ts"),
    source("app/xiaoluo-brain/hooks/use-chat-agent.ts"),
    source("app/components/xiaoluo-brain-panel.tsx"),
    source("app/components/intent-console.tsx"),
  ]);
  assert.match(wire, /workContract\?: WorkGoalContract/);
  assert.match(server, /thread\.agent\.reply\(\s*params\.text,\s*params\.attachments \?\? \[\],\s*params\.images,\s*params\.workContract,\s*params\.audio,?\s*\)/);
  assert.match(server, /workContract: p\.workContract/);
  assert.match(server, /outcome\.workEvaluation \? \{ workEvaluation: outcome\.workEvaluation \}/);
  assert.match(hook, /const turnWorkContract = workContract \?\? (?:null|\(isContinueText \? lastWorkContractRef\.current : null\))/);
  assert.match(hook, /lastWorkContractRef = useRef<WorkGoalContract \| null>\(null\)/);
  assert.match(hook, /turnWorkContract \? \{ workContract: turnWorkContract \}/);
  assert.match(panel, /send: \(text: string, attachments\?: ChatAttachmentRef\[\], workContract\?: WorkGoalContract\)/);
  assert.match(panel, /brain\.send\(full, \[\], media, imageParts\.length \? imageParts : undefined, workContract\)/);
  assert.match(consoleSource, /buildWorkGoalContractContext\(draft\)/);
  assert.match(consoleSource, /workContractCtx\?\.contract/);
  // host 仍保留旧签名兼容（第 4 参可选）
  assert.match(host, /new ChatAgent\(/);
});

test("功能可用验收项：没有实测证据判未验证，不按 passed 放行", async () => {
  const wish = workContractToWishSpec({
    goal: "做一个单文件 index.html 的极简待办清单",
    deliverables: ["单文件 index.html 的极简待办清单"],
    constraints: [],
    acceptance: ["交付物「单文件 index.html 的极简待办清单」已产出且可直接查看", "功能可用：添加待办", "功能可用：勾选完成"],
    quantTargets: [],
  });
  assert.deepEqual(wish.acceptance.map((item) => item.id), ["work_crit_1", "work_crit_2", "work_crit_3"]);
  let seenPrompt = "";
  const skipped = await evaluateAcceptanceContract({
    wish,
    facts: buildWorkTaskFacts("功能都写好了，自己看截图。", []),
    evidence: "最终回复：功能都写好了；截图 renders/todo.jpg（静态）",
    subject: "任务",
    verify: async (prompt) => {
      seenPrompt = prompt;
      // 模型违规：功能项没引证据却标 passed，解析层必须拦成未验证
      return JSON.stringify({
        overall: "看起来没问题",
        results: [
          { id: "work_crit_1", status: "passed", passed: true, evidence: "代码产物 index.html 存在", reason: "文件已产出" },
          { id: "work_crit_2", status: "passed", passed: true, evidence: "", reason: "代码里实现了添加" },
          { id: "work_crit_3", status: "unverified", passed: false, evidence: "", reason: "只有静态截图，未做点击测试" },
        ],
      });
    },
  });
  assert.match(seenPrompt, /功能可用/);
  assert.match(seenPrompt, /unverified/);
  assert.match(seenPrompt, /evidence/);
  assert.equal(skipped.passed, 1, "只有交付物存在性那条通过");
  assert.equal(skipped.failed.length, 2);
  assert.equal(skipped.failed.every((item) => item.unverified === true), true, "功能项缺证据必须标未验证：" + JSON.stringify(skipped.failed));
  assert.match(skipped.failed[0].reason, /未验证/);
  assert.match(skipped.failed[1].reason, /未验证/);
});