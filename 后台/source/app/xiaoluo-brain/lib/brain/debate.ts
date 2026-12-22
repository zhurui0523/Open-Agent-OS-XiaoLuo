/**
 * 小逻 v3 —— 多视角碰撞 debate（路线图⑤：创意与决策任务）
 *
 * 对齐 AgentCore debate 的"主持人 + 多视角"骨架，裁掉 30 模块的重型程序，
 * 保留最有价值的两拍：
 *  1. 各视角独立陈述（并发调用同一模型，互不污染）；
 *  2. 主持人综合（看到全部陈述后给出取舍结论）。
 *
 * 形态：纯函数 + 复用现有 callLLM 口，无新适配器；chat-agent 以
 * debate_ideas 工具调用本模块，老板也可在对话里直接触发（"帮我从几个角度分析"）。
 */

import type { ChatMessage } from "./types";

export interface DebateCallLLM {
  (req: { messages: ChatMessage[]; tools: unknown[]; model: string }): Promise<{
    content: string;
    toolCalls?: unknown;
    usage: { promptTokens: number; completionTokens: number };
  }>;
}

export interface DebateOptions {
  callLLM: DebateCallLLM;
  model: string;
  /** 议题 */
  topic: string;
  /** 视角列表（缺省自动生成三视角：乐观推进/审慎风险/用户视角） */
  viewpoints?: string[];
  /** 每个视角陈述字数上限（默认 300） */
  maxWordsPerView?: number;
}

export interface DebatePosition {
  viewpoint: string;
  statement: string;
}

export interface DebateResult {
  positions: DebatePosition[];
  /** 主持人综合结论（含取舍理由） */
  synthesis: string;
  /** 本次 debate 消耗的 token */
  usedTokens: number;
}

const DEFAULT_VIEWPOINTS = [
  "乐观推进者：只看机会与可行性，给出最积极的落地路径",
  "审慎把关者：只看风险、成本与失败模式，泼必要的冷水",
  "最终用户代言人：只关心老板/用户的真实体验与收益",
];

/** 执行一场多视角碰撞：并发陈述 → 主持人综合 */
export async function runDebate(opts: DebateOptions): Promise<DebateResult> {
  const viewpoints = opts.viewpoints?.length ? opts.viewpoints : DEFAULT_VIEWPOINTS;
  const maxWords = opts.maxWordsPerView ?? 300;
  let usedTokens = 0;

  // 第一拍：各视角独立陈述（并发，互不可见对方观点，防随大流）
  const settled = await Promise.allSettled(
    viewpoints.map(async (vp) => {
      const resp = await opts.callLLM({
        messages: [
          {
            role: "system",
            content: `你正在一场多视角讨论中扮演：${vp}。只从该视角发言，${maxWords} 字以内，直接给观点与理由，不要客套。`,
          },
          { role: "user", content: `议题：${opts.topic}` },
        ],
        tools: [],
        model: opts.model,
      });
      usedTokens += resp.usage.promptTokens + resp.usage.completionTokens;
      return { viewpoint: vp, statement: resp.content.trim() };
    }),
  );

  const positions: DebatePosition[] = settled
    .filter(
      (r): r is PromiseFulfilledResult<DebatePosition> => r.status === "fulfilled" && Boolean(r.value.statement),
    )
    .map((r) => r.value);
  if (positions.length === 0) {
    return { positions: [], synthesis: "多视角讨论未能产出有效陈述（模型调用全部失败）。", usedTokens };
  }

  // 第二拍：主持人综合
  const briefing = positions
    .map((p, i) => `【视角 ${i + 1}：${p.viewpoint}】\n${p.statement}`)
    .join("\n\n");
  const synth = await opts.callLLM({
    messages: [
      {
        role: "system",
        content:
          "你是讨论主持人。基于各视角陈述给出综合结论：采纳什么、放弃什么、理由各一句；有冲突时明确取舍标准。不要和稀泥。",
      },
      { role: "user", content: `议题：${opts.topic}\n\n${briefing}` },
    ],
    tools: [],
    model: opts.model,
  });
  usedTokens += synth.usage.promptTokens + synth.usage.completionTokens;

  return { positions, synthesis: synth.content.trim(), usedTokens };
}

/** 把 debate 结果排成给老板看的文本（工具回流与 UI 共用口径） */
export function renderDebateResult(result: DebateResult): string {
  if (result.positions.length === 0) return result.synthesis;
  const parts = result.positions.map(
    (p, i) => `【视角 ${i + 1}：${p.viewpoint}】\n${p.statement}`,
  );
  return [...parts, `【主持人综合】\n${result.synthesis}`].join("\n\n");
}

// ---------- 角色间辩论 + 投票（多 Agent 协作裁决） ----------

export interface CouncilRole {
  id?: string;
  label: string;
  prompt?: string;
}

export interface RoleCouncilOptions {
  callLLM: DebateCallLLM;
  model: string;
  topic: string;
  /** 参与角色；缺省用研究员/实现者/审查者三角色 */
  roles?: CouncilRole[];
  maxWordsPerProposal?: number;
  /** 是否执行角色投票（默认 true） */
  vote?: boolean;
}

export interface RoleCouncilResult {
  proposals: Array<{ role: string; label: string; proposal: string }>;
  votes: Array<{ voter: string; voterLabel: string; choice: string; reason: string }>;
  tally: Array<{ choice: string; votes: number }>;
  winner?: string;
  tied: boolean;
  synthesis: string;
  usedTokens: number;
}

const DEFAULT_COUNCIL_ROLES: CouncilRole[] = [
  { id: "researcher", label: "研究员", prompt: "你从事实、用户价值与证据出发提方案。" },
  { id: "coder", label: "实现者", prompt: "你从可落地、成本与交付效率出发提方案。" },
  { id: "reviewer", label: "审查者", prompt: "你从风险、反例与合规边界出发提方案。" },
];

function parseVoteChoice(text: string, proposalCount: number): string | null {
  const raw = String(text ?? "");
  const explicit = raw.match(/(?:提案|方案|选择|投给|支持)\s*[:：]?\s*([1-9])/);
  if (explicit) {
    const index = Number(explicit[1]) - 1;
    if (index >= 0 && index < proposalCount) return String(index + 1);
  }
  const leading = raw.trim().match(/^([1-9])(?:[\.、．:：\s]|$)/);
  if (leading) {
    const index = Number(leading[1]) - 1;
    if (index >= 0 && index < proposalCount) return String(index + 1);
  }
  return null;
}

/**
 * 角色间辩论 + 投票：
 * 1) 各角色独立提案（互不可见，防随大流）；
 * 2) 各角色看到全部提案后投票（必须带理由）；
 * 3) 计票，平票时由主持人按证据与风险裁决；最后输出综合结论。
 */
export async function runRoleCouncil(opts: RoleCouncilOptions): Promise<RoleCouncilResult> {
  const roles = opts.roles?.length ? opts.roles.slice(0, 4) : DEFAULT_COUNCIL_ROLES;
  const maxWords = opts.maxWordsPerProposal ?? 260;
  let usedTokens = 0;

  const settled = await Promise.allSettled(
    roles.map(async (role, index) => {
      const resp = await opts.callLLM({
        messages: [
          {
            role: "system",
            content:
              "你是多角色决策会议中的「" + role.label + "」。" +
              (role.prompt ? role.prompt + " " : "") +
              "只从本角色立场给出一个可执行提案，" + maxWords + " 字以内，直接给结论与理由，不要客套。",
          },
          { role: "user", content: "议题：" + opts.topic },
        ],
        tools: [],
        model: opts.model,
      });
      usedTokens += (resp.usage?.promptTokens ?? 0) + (resp.usage?.completionTokens ?? 0);
      return {
        role: role.id ?? "role_" + (index + 1),
        label: role.label,
        proposal: String(resp.content ?? "").trim(),
      };
    }),
  );

  const proposals = settled
    .filter((item): item is PromiseFulfilledResult<{ role: string; label: string; proposal: string }> =>
      item.status === "fulfilled" && Boolean(item.value.proposal),
    )
    .map((item) => item.value);
  if (!proposals.length) {
    return {
      proposals: [],
      votes: [],
      tally: [],
      tied: false,
      synthesis: "角色辩论未能产出有效提案（模型调用全部失败）。",
      usedTokens,
    };
  }

  const briefing = proposals
    .map((p, index) => "【提案 " + (index + 1) + "｜" + p.label + "】\n" + p.proposal)
    .join("\n\n");
  const votes: Array<{ voter: string; voterLabel: string; choice: string; reason: string }> = [];
  if (opts.vote !== false && proposals.length > 1) {
    const voteSettled = await Promise.allSettled(
      roles.map(async (role, index) => {
        const resp = await opts.callLLM({
          messages: [
            {
              role: "system",
              content:
                "你是「" + role.label + "」，现在需要投票。只输出格式：选择：<提案编号 1-" + proposals.length + ">；理由：<一句话>。必须选一个，不要弃权。",
            },
            { role: "user", content: "议题：" + opts.topic + "\n\n" + briefing },
          ],
          tools: [],
          model: opts.model,
        });
        usedTokens += (resp.usage?.promptTokens ?? 0) + (resp.usage?.completionTokens ?? 0);
        const text = String(resp.content ?? "").trim();
        const choice = parseVoteChoice(text, proposals.length) ?? "1";
        const reason = (text.match(/理由[：:]\s*([\s\S]+)/)?.[1] ?? text).trim().slice(0, 180);
        return { voter: role.id ?? "role_" + (index + 1), voterLabel: role.label, choice, reason };
      }),
    );
    for (const item of voteSettled) {
      if (item.status === "fulfilled") votes.push(item.value);
    }
  }

  const counts = new Map<string, number>();
  for (const vote of votes) counts.set(vote.choice, (counts.get(vote.choice) ?? 0) + 1);
  const tally = [...counts.entries()]
    .map(([choice, count]) => ({ choice, votes: count }))
    .sort((a, b) => b.votes - a.votes || Number(a.choice) - Number(b.choice));
  const topVotes = tally[0]?.votes ?? 0;
  const topChoices = tally.filter((item) => item.votes === topVotes && topVotes > 0);
  const tied = topChoices.length > 1;
  const winner = topChoices.length === 1 ? topChoices[0].choice : undefined;
  const voteSummary = votes
    .map((vote) => vote.voterLabel + " 投提案" + vote.choice + "：" + vote.reason)
    .join("\n");

  const synth = await opts.callLLM({
    messages: [
      {
        role: "system",
        content:
          "你是多角色决策会议的主持人。请根据提案与投票结果给出最终裁决：说明采纳哪份提案或如何融合、少数派保留意见、冲突如何裁决（证据优先、风险一票否决）。不要和稀泥。",
      },
      {
        role: "user",
        content:
          "议题：" + opts.topic +
          "\n\n" + briefing +
          (voteSummary ? "\n\n【角色投票】\n" + voteSummary + "\n计票：" + tally.map((item) => "提案" + item.choice + "=" + item.votes + "票").join("、") : "") +
          (winner ? "\n多数票：提案" + winner : tied ? "\n投票平票：请主持人明确裁决" : ""),
      },
    ],
    tools: [],
    model: opts.model,
  });
  usedTokens += (synth.usage?.promptTokens ?? 0) + (synth.usage?.completionTokens ?? 0);

  return {
    proposals,
    votes,
    tally,
    ...(winner ? { winner } : {}),
    tied,
    synthesis: String(synth.content ?? "").trim(),
    usedTokens,
  };
}

export function renderRoleCouncilResult(result: RoleCouncilResult): string {
  if (!result.proposals.length) return result.synthesis;
  const parts = result.proposals.map(
    (p, index) => "【提案 " + (index + 1) + "｜" + p.label + "】\n" + p.proposal,
  );
  if (result.votes.length) {
    parts.push(
      "【角色投票】\n" +
        result.votes.map((vote) => "- " + vote.voterLabel + " → 提案" + vote.choice + "：" + vote.reason).join("\n"),
    );
    parts.push(
      "【计票】" + result.tally.map((item) => "提案" + item.choice + " " + item.votes + " 票").join(" · ") +
        (result.tied ? "（平票，由主持人裁决）" : result.winner ? "（多数票：提案" + result.winner + "）" : ""),
    );
  }
  parts.push("【主持人裁决】\n" + result.synthesis);
  return parts.join("\n\n");
}
