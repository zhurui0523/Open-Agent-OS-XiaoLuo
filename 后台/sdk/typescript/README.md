# Open AI Agent OS TypeScript SDK

P7 对外 TypeScript SDK。第三方只声明组件，不修改 Kernel。

## 构建

```powershell
cd "D:\projects\xiaoluo ai agent OS\后台\sdk\typescript"
& "..\..\source\node_modules\.bin\tsc.cmd" -p tsconfig.json
node dist/examples/quickstart.js
```

## 使用

```ts
import { defineSkill, AgentOSClient } from "@xiaoluo/agentos-sdk";

const skill = defineSkill({
  id: "dev.skill.example",
  name: "示例 Skill",
  version: "1.0.0",
  instructions: "读取文本并输出摘要。",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  outputSchema: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
});

const client = new AgentOSClient({
  baseUrl: "http://127.0.0.1:3000",
  apiKey: process.env.AGENTOS_API_KEY,
  workspaceId: process.env.AGENTOS_WORKSPACE_ID,
});

await client.validate(skill);
// 强制签名环境下，signature 与 publisherKeyId 由 agentos CLI sign 生成
await client.publish(skill, {
  changelog: "首个版本",
  signature: process.env.AGENTOS_SIGNATURE,
  publisherKeyId: process.env.AGENTOS_PUBLISHER_KEY_ID,
});
```

## 能力

- `defineSkill` / `defineAgent` / `definePlugin` / `defineApp` / `defineWorkflow` / `defineTool`
- `AgentOSClient`：协议读取、Manifest 校验、Canonical Manifest、发布、Marketplace 安装、评价、回滚、混合调用
- `listPublishers` / `registerPublisher`：可信发布者登记
- 与 Package 2.0 共用内部载体，对外协议版本为 `1.0.0`
