/**
 * render_screenshot：服务端无头截图口。
 *  - 真实截图链路（有 Chrome/Edge 时跑）：本地 HTML → 静态服务 → CDP 截图 + 标题 + console 报错；
 *  - 引擎接线：结果落盘路径写回模型、视觉模型附图、无视觉模型不附图。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = new URL("../", import.meta.url);
const appPath = (p) => fileURLToPath(new URL("app/" + p, ROOT));
const app = (p) => pathToFileURL(appPath(p)).href;

const R = await import(app("lib/brain-render.ts"));
const { createChatAgent } = await import(app("xiaoluo-brain/lib/brain/agent-host.ts"));
const { buildChatToolSchemas } = await import(app("xiaoluo-brain/lib/brain/chat-tools.ts"));

test("真实链路：本地 HTML 截图返回尺寸/标题/console 报错，并落盘", { skip: !R.findChromeExecutable() && "本机无 Chrome/Edge" }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "xl-render-test-"));
  const out = path.join(dir, "shot.jpg");
  try {
    await fs.writeFile(
      path.join(dir, "index.html"),
      `<!doctype html><html><head><meta charset="utf-8"><title>渲染测试页</title>
<style>body{margin:0;background:#102030;color:#fff;font:48px sans-serif}</style></head>
<body><h1>Hello 小逻</h1><script>console.error("Boom-test");</script></body></html>`,
      "utf8",
    );
    const res = await R.captureWebScreenshot({
      workspaceRoot: dir,
      file: "index.html?from=test",
      width: 480,
      height: 320,
      waitMs: 150,
      format: "jpeg",
      outputPath: out,
    });
    assert.equal(res.width, 480);
    assert.equal(res.height, 320);
    assert.equal(res.mimeType, "image/jpeg");
    assert.equal(res.title, "渲染测试页");
    assert.ok(res.bytes.length > 800, "JPEG 应有实际画面");
    assert.ok(res.url.includes("from=test"), "query 应带进截图 URL");
    const stat = await fs.stat(out);
    assert.equal(stat.size, res.bytes.length, "落盘字节数应与返回一致");
    assert.ok(
      res.consoleErrors.some((line) => line.includes("Boom-test")),
      "console.error 应被收集：" + JSON.stringify(res.consoleErrors),
    );

    const workspaceShot = await R.captureScreenshotToWorkspace(dir, {
      file: "index.html?from=workspace",
      width: 320,
      height: 200,
      waitMs: 100,
      label: "ref-v1",
    });
    assert.match(workspaceShot.path, /^renders\/ref-v1-\d{14}\.jpg$/);
    const saved = await fs.stat(path.join(dir, workspaceShot.path));
    assert.ok(saved.size > 500, "工作区落盘版应真的写出截图");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("本地文件拒绝越界路径", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "xl-render-guard-"));
  try {
    await assert.rejects(
      () => R.captureWebScreenshot({ workspaceRoot: dir, file: "../outside.html", width: 320, height: 200 }),
      /工作区内/,
    );
    await assert.rejects(
      () => R.captureWebScreenshot({ url: "file:///C:/Windows/win.ini", width: 320, height: 200 }),
      /只支持 http\/https/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("工具注册：带 render 口才出现 render_screenshot schema", () => {
  const withoutRender = buildChatToolSchemas({
    fsEnabled: false,
    commandEnabled: false,
    gitEnabled: false,
    browserEnabled: false,
  });
  assert.ok(!JSON.stringify(withoutRender).includes('"render_screenshot"'));
  const withRender = buildChatToolSchemas({
    fsEnabled: false,
    commandEnabled: false,
    gitEnabled: false,
    browserEnabled: false,
    renderEnabled: true,
  });
  const schema = withRender.find((item) => item?.function?.name === "render_screenshot");
  assert.ok(schema, "renderEnabled 时应注册 render_screenshot");
  assert.match(schema.function.description, /无头浏览器/);
  assert.ok(schema.function.parameters.properties.url);
  assert.ok(schema.function.parameters.properties.file);
});

test("引擎接线：有视觉能力则附图，无视觉能力不附图但如实说明", async () => {
  const usage = { promptTokens: 10, completionTokens: 5 };
  const shotDataUrl = "data:image/jpeg;base64,QUJD";

  async function run(modelVision) {
    const requests = [];
    let n = 0;
    const responses = [
      { content: "", usage, toolCalls: [{ id: "r1", name: "render_screenshot", arguments: { file: "index.html", label: "v1" } }] },
      { content: "看完了。", usage },
    ];
    const ports = {
      callLLM: async (req) => {
        requests.push(req);
        return responses[Math.min(n++, responses.length - 1)];
      },
      postUI: () => {},
      render: {
        modelVision: () => modelVision,
        screenshot: async () => ({
          dataUrl: shotDataUrl,
          width: 924,
          height: 2034,
          path: "renders/v1-20261220.jpg",
          url: "http://127.0.0.1:8765/index.html",
          title: "西湖 · 暴雪夜",
          consoleErrors: [],
        }),
      },
    };
    const agent = createChatAgent({ ports, model: "vision-model", conversationId: "cid-render-" + String(modelVision) });
    await agent.reply("截一张页面看效果");
    return requests;
  }

  const seeing = await run(true);
  assert.equal(seeing.length, 2);
  const withImage = seeing[1].messages.filter((m) => m.role === "user" && m.images?.length);
  assert.equal(withImage.length, 1);
  assert.equal(withImage[0].images[0].dataUrl, shotDataUrl);
  const toolResult = seeing[1].messages.find((m) => m.role === "tool" && m.toolName === "render_screenshot");
  assert.match(toolResult.content, /renders\/v1-20261220\.jpg/);
  assert.match(toolResult.content, /console 报错：无/);
  assert.match(toolResult.content, /图片随下一条消息附上/);

  const blind = await run(false);
  const blindTool = blind[1].messages.find((m) => m.role === "tool" && m.toolName === "render_screenshot");
  assert.match(blindTool.content, /不支持图片输入/);
  assert.ok(!blind[1].messages.some((m) => m.images?.length), "无视觉能力不应附图");
});

test("引擎接线：write_code 产物直接给 render_screenshot 时携带 codeFiles（不必先手动复制到工作区）", async () => {
  const usage = { promptTokens: 10, completionTokens: 5 };
  const shots = [];
  const pageHtml = "<!doctype html><html><body><h1>对话产物直接截图</h1></body></html>";
  const queue = [
    {
      content: "",
      usage,
      toolCalls: [
        {
          id: "w1",
          name: "write_code",
          arguments: { entryFile: "index.html", files: [{ path: "index.html", language: "html", content: pageHtml }] },
        },
      ],
    },
    { content: "", usage, toolCalls: [{ id: "r1", name: "render_screenshot", arguments: { file: "index.html", label: "artifact" } }] },
    { content: "已完成并截图自检。", usage },
  ];
  let n = 0;
  const ports = {
    callLLM: async (req) => {
      const first = req.messages[0];
      if (first?.role === "system" && (String(first.content).includes("你是交付物核对员") || String(first.content).includes("你是独立的验收员"))) {
        return { content: '{"ok":true,"gaps":[]}', usage };
      }
      return queue[Math.min(n++, queue.length - 1)];
    },
    postUI: () => {},
    render: {
      modelVision: () => false,
      screenshot: async (req) => {
        shots.push(req);
        return {
          dataUrl: "data:image/jpeg;base64,QUJD",
          width: 430,
          height: 800,
          path: "renders/artifact-20261220.jpg",
          url: "http://127.0.0.1:8765/index.html",
          title: "对话产物",
          consoleErrors: [],
        };
      },
    },
  };
  const agent = createChatAgent({ ports, model: "text-model", conversationId: "cid-render-artifact" });
  await agent.reply("做一个页面并截图验收");
  assert.equal(shots.length, 1, "render_screenshot 应被调用一次");
  assert.equal(shots[0].file, "index.html");
  assert.ok(Array.isArray(shots[0].codeFiles) && shots[0].codeFiles.length === 1, "应把本轮 write_code 产物一并交给截图口");
  assert.equal(shots[0].codeFiles[0].path, "index.html");
  assert.equal(shots[0].codeFiles[0].content, pageHtml);
  assert.equal(shots[0].entryFile, "index.html");
});