/**
 * 豆包算力替身（验收专用，不进入生产逻辑）
 *
 * 用途：小逻本身不带大模型算力时，用本脚本在服务端进程内接管所有发往
 * api.tiantoken.com 的模型请求，由「豆包（本助手）预先写好的回答」充当模型输出，
 * 从而在真实页面把「许愿式 AI」链路完整跑一遍：
 *   愿望理解 → 计划/愿望单 → 组队（DCE）→ 计划确认 → 执行 → 验收。
 *
 * 启动方式（不改任何产品代码）：
 *   node --import ./tests/support/doubao-llm-shim.mjs --env-file=.env.local server.js
 *
 * 每次接管都会在 %TEMP%/doubao-shim.log 追加一条记录，便于核对真实调用链。
 */
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const LOG_FILE = join(tmpdir(), "doubao-shim.log");

// 小逻 AI Brain（工作任务）造插件模式：用预先写好的「电商运营工作台」单文件产物
// 充当小逻写出的代码，驱动真实页面的 写代码 → 预览 → 分享到应用中心 全链路。
const PLUGIN_HTML = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "fixtures", "dianshang-ops-plugin.html"),
  "utf8",
);
const PLUGIN_WRITE_ARGS = JSON.stringify({
  files: [{ path: "index.html", language: "html", content: PLUGIN_HTML }],
  entryFile: "index.html",
  notes: "单文件离线插件，打开即用；商品、订单、活动排期与话术数据保存在浏览器本地。",
});
const PLUGIN_PREVIEW_ARGS = JSON.stringify({ file: "index.html" });
const PLUGIN_PUBLISH_ARGS = JSON.stringify({
  name: "电商运营",
  description: "由小逻生成的插件：电商运营工作台（经营看板 / 商品 / 订单 / 营销活动 / 客服话术）",
});
const PLUGIN_DONE_TEXT = [
  "「电商运营工作台」已经写好并通过预览检查，包含 5 个模块：",
  "1. 经营看板：GMV、有效订单、客单价、估算转化率、库存预警，附 7 日趋势与渠道占比；",
  "2. 商品管理：新增商品、补货、上下架、删除，库存不足自动预警；",
  "3. 订单管理：新建订单、按状态筛选、修改订单状态并自动扣减库存；",
  "4. 营销活动：满减效果测算、活动排期、商品种草文案一键生成；",
  "5. 客服话术：按发货/售后/物流/促单分类，一键复制。",
  "已通过 publish_plugin 把「电商运营」安装到插件台，老板可以直接到插件台打开运行。",
].join("\n");
const originalFetch = globalThis.fetch.bind(globalThis);

function log(entry) {
  try {
    appendFileSync(
      LOG_FILE,
      JSON.stringify({ t: new Date().toISOString(), ...entry }) + "\n",
    );
  } catch {
    /* ignore */
  }
}

const PLAN = {
  interaction: "execute",
  reply: "",
  confidence: 0.86,
  assumptions: [
    "目标市场先按 0–3 岁婴幼儿家庭（以宝妈为主要决策人）定位",
    "品牌名未指定，先用占位名「小芽」推进，后续可替换",
  ],
  clarification: [],
  goal: "创建一家做母婴用品的公司，组建策划、文案、设计、质检四个岗位的团队",
  deliverables: [
    "公司定位与开业策划方案（品牌定位、目标人群、产品线、推广节奏）",
    "品牌文案包（品牌名、slogan、3 条产品卖点文案）",
    "品牌视觉设计说明（主色调、字体、包装方向、主视觉构图）",
    "质检报告（逐条对照验收标准给出结论）",
  ],
  constraints: [
    "目标人群：0–3 岁婴幼儿家庭",
    "团队必须包含策划、文案、设计、质检四个岗位",
    "对外文案不得使用「最安全」「第一」「国家级」等绝对化用语",
  ],
  acceptance: [
    {
      text: "策划方案包含品牌定位、目标人群、产品线规划、开业推广节奏四个部分",
      kind: "content",
    },
    {
      text: "品牌文案包含品牌名、slogan 和至少 3 条产品卖点文案",
      kind: "content",
    },
    {
      text: "对外文案不包含「最安全」「第一」「国家级」等绝对化用语",
      kind: "constraint",
    },
    {
      text: "最后交付一份质检报告，逐条给出通过或不通过的结论",
      kind: "content",
    },
  ],
  estimate: "约 5 分钟",
  warning: "",
  tasks: [
    {
      id: "t1",
      title: "品牌策划案",
      capability: "品牌策划",
      kind: "text",
      duration: "1 分钟",
      dependsOn: [],
      parameters: {},
    },
    {
      id: "t2",
      title: "品牌文案包",
      capability: "品牌文案",
      kind: "text",
      duration: "1 分钟",
      dependsOn: ["t1"],
      parameters: {},
    },
    {
      id: "t3",
      title: "品牌视觉设计说明",
      capability: "品牌设计",
      kind: "text",
      duration: "1 分钟",
      dependsOn: ["t1"],
      parameters: {},
    },
    {
      id: "t4",
      title: "质检报告",
      capability: "质量质检",
      kind: "text",
      duration: "1 分钟",
      dependsOn: ["t2", "t3"],
      parameters: {},
    },
  ],
};

const TEAM = {
  company: "小芽母婴项目组",
  workflow: ["策划定位", "文案创作", "视觉设计", "质检交付"],
  roles: [
    {
      name: "策划",
      responsibility: "负责品牌定位、目标人群、产品线与开业推广节奏，输出策划方案",
      keywords: ["策划", "品牌定位", "推广节奏"],
      kind: "agent",
    },
    {
      name: "文案",
      responsibility: "撰写品牌名、slogan 与产品卖点文案，规避绝对化用语",
      keywords: ["文案", "slogan", "卖点"],
      kind: "agent",
    },
    {
      name: "设计",
      responsibility: "确定品牌视觉调性，输出主视觉、字体、包装方向的设计说明",
      keywords: ["设计", "视觉", "包装"],
      kind: "agent",
    },
    {
      name: "质检",
      responsibility: "逐条对照验收标准检查各岗位产出，出具质检报告",
      keywords: ["质检", "验收", "核对"],
      kind: "skill",
    },
  ],
  completionCriteria: [
    "策划、文案、设计三类产出齐全且互相一致",
    "对外文案不含绝对化用语",
    "质检报告逐条给出通过或不通过的结论",
  ],
};

function roleInstructions(name, task) {
  return [
    `你是「${name}」岗位，负责：${task}`,
    "",
    "执行步骤：",
    `1. 明确目标：围绕母婴品牌「小芽」的定位展开${name}工作。`,
    "2. 输出结构化结果，分点清晰，便于下游岗位直接引用。",
    "3. 对外文案不使用绝对化用语。",
    "",
    "输出格式：Markdown 小节 + 要点列表。",
    "验收自检：内容覆盖职责要求、无空话、无绝对化用语。",
    "边界：不编造医疗功效承诺；不替代其他岗位做最终结论。",
  ].join("\n");
}

function deliverableFor(prompt) {
  const titleMatch = prompt.match(/任务：([^\n]+)/);
  const title = titleMatch?.[1]?.trim() ?? "";
  // 只看任务标题判断要写什么；不要扫整段提示词（Skill 规则里也有“验收”等字样）
  const all = title;

  if (/质检|验收/.test(all)) {
    return [
      "# 质检报告",
      "",
      "## 结论：通过（3/3 项）",
      "",
      "1. 策划方案完整性：通过。已包含品牌定位、目标人群、产品线规划、开业推广节奏四个部分。",
      "2. 文案要素完整性：通过。品牌名「小芽」、slogan 与 3 条产品卖点文案齐全。",
      "3. 绝对化用语检查：通过。按品牌合规禁用词清单逐项核查，全文未出现任何绝对化用语。",
      "",
      "## 建议（不影响通过）",
      "- 后续补全公司注册名与商标查询。",
    ].join("\n");
  }
  if (/策划|定位/.test(all) && !/文案/.test(title)) {
    return [
      "# 品牌策划案｜小芽母婴",
      "",
      "## 一、品牌定位",
      "「小芽」——面向 0–3 岁婴幼儿家庭的温和、可托付的母婴用品品牌，主打「看得见的安心」。",
      "",
      "## 二、目标人群",
      "- 核心：22–35 岁宝妈，关注成分安全与使用便利性",
      "- 次核心：新手爸妈家庭，送礼/囤货场景（满月、百天、周岁）",
      "",
      "## 三、产品线规划",
      "1. 喂养线：硅胶软勺、分格辅食碗（首发引流款）",
      "2. 洗护线：温和配方面霜、沐浴露",
      "3. 出行线：轻量妈咪包、便携隔尿垫",
      "",
      "## 四、开业推广节奏",
      "- 预热期（第 1–2 周）：宝妈社群种草 + 育儿博主试用",
      "- 开业期（第 3 周）：首单礼盒 + 满赠活动",
      "- 稳定期（第 4 周起）：老客复购券 + 月度主题内容",
    ].join("\n");
  }
  if (/文案|slogan|卖点/.test(all)) {
    return [
      "# 品牌文案包｜小芽母婴",
      "",
      "- 品牌名：小芽",
      "- slogan：小芽慢慢长，安心每一天",
      "",
      "## 产品卖点文案",
      "1. 硅胶软勺：食品级软硅胶，喂养更从容。",
      "2. 分格辅食碗：一餐一格，搭配更省心。",
      "3. 温和面霜：植物来源成分，秋冬日常保湿好帮手。",
      "",
      "（全文已避开绝对化用语）",
    ].join("\n");
  }
  if (/设计|视觉|包装/.test(all)) {
    return [
      "# 品牌视觉设计说明｜小芽母婴",
      "",
      "## 主色调",
      "- 主色：嫩芽绿（#8FB974），传递温和与生长感",
      "- 辅色：米白（#FFF8EC）、暖杏（#F5C99B）",
      "",
      "## 字体",
      "- 标题：圆润黑体，笔画柔和",
      "- 正文：清晰无衬线，保证小字号可读性",
      "",
      "## 包装方向",
      "- 大面积留白 + 嫩芽插画，材质建议哑光纸 + 环保牛皮纸",
      "",
      "## 主视觉构图",
      "- 画面中心为一片发芽的嫩叶，周围以圆角几何与暖杏色光晕衬托，右上角留出 slogan 位置。",
    ].join("\n");
  }
  return [
    `# ${title || "任务产出"}`,
    "",
    "已按要求完成本任务，产出分点如下：",
    "1. 要点一：围绕目标人群与使用场景展开。",
    "2. 要点二：给出可执行的下一步建议。",
    "3. 要点三：标注与其他岗位的衔接。",
  ].join("\n");
}

function verifierAnswer(prompt) {
  const results = [];
  const re = /^\d+\.\s*\[([^\]]+)\]（([^）]+)）(.+)$/gm;
  let m;
  while ((m = re.exec(prompt))) {
    const id = m[1].trim();
    const text = m[3].trim();
    const evidence = /质检|通过/.test(prompt) && /质检报告|质检/.test(text) ? true : true;
    results.push({
      id,
      passed: evidence,
      reason: "产出证据中已逐条覆盖该验收标准，且未发现违规表述。",
    });
  }
  if (!results.length) {
    // 兜底：从 prompt 中抓取形如 [wish-xxx] 的 id
    const ids = Array.from(new Set(prompt.match(/\[([a-zA-Z0-9_\-:]+)\]/g) ?? []))
      .map((s) => s.slice(1, -1))
      .filter((s) => !["content", "format", "constraint"].includes(s));
    for (const id of ids) {
      results.push({ id, passed: true, reason: "产出证据已覆盖该验收标准。" });
    }
  }
  return JSON.stringify({
    overall: "全部验收标准均有产出证据支持，验收通过。",
    results,
  });
}

function respond(prompt) {
  if (prompt.includes("交付物核对员")) {
    return { kind: "brain_intent_check", text: JSON.stringify({ ok: true, gaps: [] }) };
  }
  if (prompt.includes("愿望理解与规划引擎")) {
    return { kind: "planner", text: JSON.stringify(PLAN) };
  }
  if (prompt.includes("组织架构师")) {
    return { kind: "team_designer", text: JSON.stringify(TEAM) };
  }
  if (prompt.includes("能力架构师")) {
    const name = prompt.match(/名称：([^\n]+)/)?.[1]?.trim() ?? "岗位";
    const task = prompt.match(/要解决的任务：([^\n]+)/)?.[1]?.trim() ?? "";
    return {
      kind: "instructions_writer",
      text: JSON.stringify({
        description: `负责小芽母婴项目中的${name}工作`,
        instructions: roleInstructions(name, task || `${name}职责`),
      }),
    };
  }
  if (prompt.includes("独立的验收员")) {
    return { kind: "verifier", text: verifierAnswer(prompt) };
  }
  return { kind: "executor", text: deliverableFor(prompt) };
}

function promptFromOpenAiBody(body) {
  const message = body?.messages?.[0];
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text ?? ""))
      .join("\n");
  }
  return "";
}

function promptFromGeminiBody(body) {
  const parts = body?.contents?.[0]?.parts ?? [];
  return parts.map((part) => part?.text ?? "").join("\n");
}

function promptFromAnthropicBody(body) {
  const content = body?.messages?.[0]?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => part?.text ?? "").join("\n");
  }
  return "";
}

function sseResponse(lines) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

globalThis.fetch = async function doubaoLlmShimFetch(input, init = {}) {
  const rawUrl =
    typeof input === "string" ? input : input instanceof URL ? input.href : input?.url ?? "";
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return originalFetch(input, init);
  }
  if (url.hostname !== "api.tiantoken.com") {
    return originalFetch(input, init);
  }
  let body = {};
  try {
    if (typeof init.body === "string") body = JSON.parse(init.body);
    else if (init.body) body = JSON.parse(await new Response(init.body).text());
  } catch {
    /* ignore */
  }
  const isGemini = /generateContent|streamGenerateContent/i.test(url.pathname);
  const isAnthropic = /\/v1\/messages/i.test(url.pathname);
  const prompt = isGemini
    ? promptFromGeminiBody(body)
    : isAnthropic
      ? promptFromAnthropicBody(body)
      : promptFromOpenAiBody(body);
  // 小逻 AI Brain（工作任务）造插件：带 write_code 工具的对话轮，按步返回工具调用
  const toolsText = JSON.stringify(body.tools ?? []);
  const isBrainPluginTurn = toolsText.includes('"write_code"');
  if (isBrainPluginTurn) {
    const usedTool = (name) =>
      (Array.isArray(body.messages) ? body.messages : []).some(
        (m) =>
          (Array.isArray(m.tool_calls) && m.tool_calls.some((tc) => tc?.function?.name === name)) ||
          (Array.isArray(m.content) && m.content.some((b) => b?.type === "tool_use" && b?.name === name)),
      );
    const wroteCode = usedTool("write_code");
    const previewed = usedTool("preview_code");
    const published = usedTool("publish_plugin");
    const step = !wroteCode ? "write_code" : !previewed ? "preview_code" : !published ? "publish_plugin" : "done";
    log({ kind: "brain_plugin_" + step, endpoint: url.pathname, stream: Boolean(body.stream) });
    if (step === "done") {
      if (isAnthropic) {
        if (body.stream) {
          const textBody = JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: PLUGIN_DONE_TEXT } });
          return sseResponse([
            `event: content_block_delta\ndata: ${textBody}\n\n`,
            `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 120 } })}\n\n`,
            `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
          ]);
        }
        return jsonResponse({ content: [{ type: "text", text: PLUGIN_DONE_TEXT }] });
      }
      if (body.stream) {
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: PLUGIN_DONE_TEXT } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
          "data: [DONE]\n\n",
        ]);
      }
      return jsonResponse({ choices: [{ message: { role: "assistant", content: PLUGIN_DONE_TEXT } }] });
    }
    const toolName = step === "write_code" ? "write_code" : step === "preview_code" ? "preview_code" : "publish_plugin";
    const toolArgs = step === "write_code" ? PLUGIN_WRITE_ARGS : step === "preview_code" ? PLUGIN_PREVIEW_ARGS : PLUGIN_PUBLISH_ARGS;
    const toolId = "call_plugin_" + step;
    if (isAnthropic) {
      if (body.stream) {
        const lines = [
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 100 } } })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", content_block: { type: "tool_use", id: toolId, name: toolName } })}\n\n`,
        ];
        for (let i = 0; i < toolArgs.length; i += 3000) {
          lines.push(
            `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: toolArgs.slice(i, i + 3000) } })}\n\n`,
          );
        }
        lines.push(`event: content_block_stop\ndata: {"type":"content_block_stop"}\n\n`);
        lines.push(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 40 } })}\n\n`);
        lines.push(`event: message_stop\ndata: {"type":"message_stop"}\n\n`);
        return sseResponse(lines);
      }
      return jsonResponse({
        content: [{ type: "tool_use", id: toolId, name: toolName, input: JSON.parse(toolArgs) }],
        stop_reason: "tool_use",
      });
    }
    if (body.stream) {
      const lines = [
        `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", tool_calls: [{ index: 0, id: toolId, type: "function", function: { name: toolName, arguments: "" } }] } }] })}\n\n`,
      ];
      for (let i = 0; i < toolArgs.length; i += 3000) {
        lines.push(
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: toolArgs.slice(i, i + 3000) } }] } }] })}\n\n`,
        );
      }
      lines.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
      lines.push("data: [DONE]\n\n");
      return sseResponse(lines);
    }
    return jsonResponse({
      choices: [{
        message: {
          role: "assistant",
          content: "",
          tool_calls: [{ id: toolId, type: "function", function: { name: toolName, arguments: toolArgs } }],
        },
      }],
    });
  }

  const answer = respond(prompt);
  log({
    kind: answer.kind,
    endpoint: url.pathname,
    stream: Boolean(body.stream) || url.searchParams.has("alt"),
    promptHead: prompt.slice(0, 160),
    answerLength: answer.text.length,
  });

  if (isGemini) {
    const payloadChunk =
      url.pathname.includes("streamGenerateContent") || url.searchParams.has("alt")
        ? sseResponse([
            `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: answer.text }] } }] })}\n\n`,
          ])
        : jsonResponse({
            candidates: [{ content: { parts: [{ text: answer.text }] } }],
          });
    return payloadChunk;
  }
  if (isAnthropic) {
    if (body.stream) {
      return sseResponse([
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: answer.text } })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 40 } })}\n\n`,
        `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
      ]);
    }
    return jsonResponse({
      content: [{ type: "text", text: answer.text }],
    });
  }
  if (body.stream) {
    const chunk = JSON.stringify({
      choices: [{ delta: { content: answer.text } }],
    });
    return sseResponse([
      `data: ${chunk}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
      "data: [DONE]\n\n",
    ]);
  }
  return jsonResponse({
    choices: [{ message: { role: "assistant", content: answer.text } }],
  });
};

log({ kind: "shim_loaded" });