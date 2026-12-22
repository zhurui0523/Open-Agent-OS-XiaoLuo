import assert from "node:assert/strict";
import test from "node:test";

import {
  docApiParameterSchema,
  docApiRequestBody,
  docApiSpecFromUiSchema,
  guessConnectionName,
  guessModelNameFromEndpoint,
  parseApiDocument,
} from "../app/lib/doc-api-import.ts";

const RUNNINGHUB_DOC = `# 欢迎使用 RunningHub API，轻松调用 RunningHub 标准模型API
### 提交请求
\`\`\`curl
curl --location --request POST 'https://www.runninghub.ai/openapi/v2/rhart-image-g-2.6-official-token/sunburst/text-to-image' \\
--header "Content-Type: application/json" \\
--header "Authorization: Bearer \${RUNNINGHUB_API_KEY}" \\
--data-raw '{
  "prompt": null,
  "size": "auto",
  "quality": "auto",
  "frameCount": null,
  "outputFormat": "png"
}'
\`\`\`
#### 请求参数说明
| 参数说明 | 类型 | 必填/可选 | AI 应用程序生成的结果。 |
| --- | --- | --- | --- |
| \`prompt\` | String | 必填 | 图像生成提示词（2-32000字符）<br>文本长度限制: 1 - 32000 |
| \`size\` | String | 可选 | 输出尺寸。使用 auto，或 1024x1024 这类尺寸。 |
| \`quality\` | String | 可选 | 生成质量；更高档位会增加耗时<br>枚举值: [auto, low, medium, high, xhigh, max] |
| \`frameCount\` | Int | 可选 | GIF 帧数，2 到 16。<br>输入范围值: 2 - 16 |
| \`outputFormat\` | String | 可选 | 输出图片格式。<br>枚举值: [jpeg, png, webp, gif, svg] |
### 查询结果
\`\`\`curl
curl --location --request POST 'https://www.runninghub.ai/openapi/v2/query' \\
--header "Content-Type: application/json" \\
--header "Authorization: Bearer \${RUNNINGHUB_API_KEY}" \\
--data-raw '{
  "taskId": "\${RUNNINGHUB_TASKID}"
}'
\`\`\`
`;

test("parses a RunningHub style doc into a request spec", () => {
  const parsed = parseApiDocument(RUNNINGHUB_DOC);
  assert.equal(parsed.error, undefined);
  const spec = parsed.spec;
  assert.ok(spec);
  assert.equal(
    spec.endpoint,
    "https://www.runninghub.ai/openapi/v2/rhart-image-g-2.6-official-token/sunburst/text-to-image",
  );
  assert.equal(spec.promptField, "prompt");
  assert.equal(spec.authMode, "bearer");
  assert.equal(spec.asset, undefined);
  assert.deepEqual(spec.poll, {
    url: "https://www.runninghub.ai/openapi/v2/query",
    method: "POST",
    taskIdField: "taskId",
  });

  const quality = spec.parameters.find((item) => item.key === "quality");
  assert.deepEqual(quality?.enum, ["auto", "low", "medium", "high", "xhigh", "max"]);
  // 标题取说明正文第一句，不把类型和必填拼进去
  assert.equal(quality?.title, "生成质量");
  const frameCount = spec.parameters.find((item) => item.key === "frameCount");
  assert.equal(frameCount?.default, undefined);
});

test("builds a request body from the spec and asks only for known fields", () => {
  const spec = parseApiDocument(RUNNINGHUB_DOC).spec;
  assert.ok(spec);
  const body = docApiRequestBody(spec, "一只瓷娃娃", [], {
    size: "2048x1152",
    quality: "high",
    frameCount: "",
  });
  assert.equal(body.prompt, "一只瓷娃娃");
  assert.equal(body.size, "2048x1152");
  assert.equal(body.quality, "high");
  assert.equal(body.outputFormat, "png");
  // 空值不发送，让上游走自己的默认
  assert.equal("frameCount" in body, false);
});

test("keeps reference images when the doc has an asset field", () => {
  const parsed = parseApiDocument(`\`\`\`curl
curl --request POST 'https://api.example.com/v1/image-to-image' \\
--header "x-api-key: $KEY" \\
--data-raw '{"prompt":"","imageUrls":[],"resolution":"1k"}'
\`\`\``);
  assert.ok(parsed.spec);
  assert.equal(parsed.spec.authMode, "x-api-key");
  assert.deepEqual(parsed.spec.asset, { field: "imageUrls", list: true });
  const body = docApiRequestBody(parsed.spec, "改一下", ["https://x/a.png"], {});
  assert.deepEqual(body.imageUrls, ["https://x/a.png"]);
  assert.equal(body.resolution, "1k");
});

test("rejects docs without a curl example", () => {
  const parsed = parseApiDocument("# 某个接口\n只有一个 GET 地址 https://api.example.com/run");
  assert.equal(parsed.spec, null);
  assert.match(parsed.error ?? "", /curl/);
});

test("round-trips the spec through ui_schema_json", () => {
  const spec = parseApiDocument(RUNNINGHUB_DOC).spec;
  assert.ok(spec);
  const restored = docApiSpecFromUiSchema({ requestSpec: spec });
  assert.deepEqual(restored?.poll, spec.poll);
  assert.equal(restored?.endpoint, spec.endpoint);
  assert.equal(docApiSpecFromUiSchema({}), null);

  const schema = docApiParameterSchema(spec);
  assert.equal(schema.properties.quality.type, "string");
  assert.deepEqual(schema.properties.quality.enum, spec.parameters.find(
    (item) => item.key === "quality",
  )?.enum);
});

test("guesses a usable connection name and model id", () => {
  const endpoint =
    "https://www.runninghub.ai/openapi/v2/rhart-image-g-2.6-official-token/sunburst/text-to-image";
  assert.equal(guessModelNameFromEndpoint(endpoint), "rhart-image-g-2.6-official-token");
  assert.equal(
    guessConnectionName(endpoint, "欢迎使用 RunningHub API，轻松调用 RunningHub 标准模型API"),
    "RunningHub · rhart-image-g-2.6-official-token",
  );
});
