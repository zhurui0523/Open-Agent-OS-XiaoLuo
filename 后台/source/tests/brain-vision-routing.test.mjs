/**
 * 截图入上下文修复：视觉能力按登记处约束判定；对话模型列表排除生成端点
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = new URL("../", import.meta.url);
const appPath = (p) => fileURLToPath(new URL("app/" + p, ROOT));
const app = (p) => pathToFileURL(appPath(p)).href;

const V = await import(app("lib/model-vision.ts"));
const E = await import(app("lib/model-endpoints.ts"));
const C = await import(app("lib/model-input-constraints.ts"));
const { createChatAgent } = await import(app("xiaoluo-brain/lib/brain/agent-host.ts"));

test("视觉判定：登记处 image 上限优先于名字（0 = 明确否定，>0 = 明确肯定）", () => {
  const zero = { maxTotal: 5, maxByType: { image: 0, video: 0, audio: 0, document: 1 } };
  const two = { maxTotal: 5, maxByType: { image: 2, video: 0, audio: 0, document: 1 } };
  assert.equal(V.modelSupportsVision({ modelId: "doubao-vision", inputConstraints: zero }), false);
  assert.equal(V.modelSupportsVision({ modelId: "plain-text-model", inputConstraints: two }), true);
  assert.equal(V.modelSupportsVision({ modelId: "plain-text-model", inputConstraints: {"maxTotal":5,"maxByType":{image:0, video:0, audio:0, document:1} } }), false);
});

test("视觉判定：没有约束时按 modalities 与模型族名兜底", () => {
  assert.equal(V.modelSupportsVision({ modelId: "whatever", modalities: ["text", "image"] }), true);
  assert.equal(V.modelSupportsVision({ modelId: "doubao-seed-1.6" }), true);
  assert.equal(V.modelSupportsVision({ modelId: "gpt-4o-mini" }), true);
  assert.equal(V.modelSupportsVision({ modelId: "claude-sonnet-4" }), true);
  assert.equal(V.modelSupportsVision({ modelId: "deepseek-chat" }), false);
  assert.equal(V.modelSupportsVision({ modelId: "" }), false);
});

test("视觉判定：出厂全零素材表不是否定（text 连接默认值），回落 modalities 与名字", () => {
  // 登记处对 text 连接的出厂默认就是全零；序列化还会把没填过的行补成这份。
  // 拿它当「明确无视觉」会把每个对话模型都判成瞎子（2026-11-17 凌晨截图事故的根因）。
  const factory = C.defaultModelInputConstraints("text", "openai-compatible");
  assert.equal(factory.maxTotal, 0);
  assert.equal(factory.maxByType.image, 0);
  for (const modelId of ["gpt-4o", "claude-sonnet-4", "gemini-2.5-pro", "doubao-seed-1.6", "glm-4v"]) {
    assert.equal(V.modelSupportsVision({ modelId, inputConstraints: factory }), true, modelId);
  }
  assert.equal(V.modelSupportsVision({ modelId: "deepseek-chat", inputConstraints: factory }), false);
  assert.equal(
    V.modelSupportsVision({ modelId: "whatever", modalities: ["text", "image"], inputConstraints: factory }),
    true,
  );
  // 填过表（任一上限为正）时 image=0 仍是明确否定，名字覆盖不了
  const configured = { maxTotal: 0, maxByType: { image: 0, video: 0, audio: 0, document: 2 } };
  assert.equal(V.modelSupportsVision({ modelId: "gpt-4o", inputConstraints: configured }), false);
});

test("真跑：出厂全零表 + 视觉模型名 → 整桌截图的图片真挂进下一条请求；判无视觉时不挂", async () => {
  const factory = C.defaultModelInputConstraints("text", "openai-compatible");
  const usage = { promptTokens: 10, completionTokens: 5 };
  const shot = { dataUrl: "data:image/png;base64,QUJD", width: 1920, height: 1080 };

  async function run(modelId) {
    const requests = [];
    let n = 0;
    const responses = [
      { content: "", usage, toolCalls: [{ id: "s1", name: "desktop_screenshot", arguments: {} }] },
      { content: "看完了。", usage },
    ];
    const ports = {
      callLLM: async (req) => {
        requests.push(req);
        return responses[Math.min(n++, responses.length - 1)];
      },
      postUI: () => {},
      desktop: { capture: async () => shot, operate: async () => "ok" },
      vision: {
        modelVision: V.modelSupportsVision({ modelId, inputConstraints: factory }),
        capture: async () => shot,
        operate: async () => "ok",
        dom: async () => "<html></html>",
        navigate: async () => "ok",
      },
    };
    const agent = createChatAgent({ ports, model: modelId, conversationId: "cid-vision-" + modelId });
    await agent.reply("截一张当前屏幕");
    return requests;
  }

  const seeing = await run("gpt-4o");
  assert.equal(seeing.length, 2);
  const obs = seeing[1].messages.filter((m) => m.role === "user" && m.images?.length);
  assert.equal(obs.length, 1, JSON.stringify(seeing[1].messages.map((m) => m.role)));
  assert.equal(obs[0].images[0].dataUrl, shot.dataUrl);
  const toolResult = seeing[1].messages.find((m) => m.role === "tool" && m.toolName === "desktop_screenshot");
  assert.match(toolResult.content, /整桌截图完成/);

  const blind = await run("deepseek-chat");
  const blindTool = blind[1].messages.find((m) => m.role === "tool" && m.toolName === "desktop_screenshot");
  assert.match(blindTool.content, /不支持图片输入/);
  assert.match(blindTool.content, /图片上限调到 ≥1/, "拒绝时要留下登记处这个逃生口");
  assert.ok(!blind[1].messages.some((m) => m.images?.length), "判无视觉就不该挂图");
});

test("端点判定：聊天只认 chat/completions 与 messages，图片/视频生成端点被挡", () => {
  assert.equal(E.isChatEndpointKind("https://api.openai.com/v1/chat/completions"), true);
  assert.equal(E.isChatEndpointKind("https://api.anthropic.com/v1/messages"), true);
  assert.equal(E.isChatEndpointKind("https://ark.cn-beijing.volces.com/api/v3/images/generations"), false);
  assert.equal(E.isChatEndpointKind("https://ark.cn-beijing.volces.com/api/v3/videos"), false);
  assert.equal(E.isChatEndpointKind(""), true);
});

test("接线：面板过滤生成端点、用统一视觉判定；网关错误文案不再甩「智能创作」", async () => {
  const panel = await fs.readFile(appPath("components/xiaoluo-brain-panel.tsx"), "utf8");
  assert.match(panel, /isChatEndpointKind\(model\.baseUrl/);
  assert.match(panel, /modelSupportsVision\(\{/);
  assert.ok(!panel.includes("智能创作暂不支持该类型模型连接"));
  const gateway = await fs.readFile(appPath("lib/brain-llm-gateway.ts"), "utf8");
  assert.match(gateway, /这个模型连接不是对话模型/);
});
