import {
  AgentOSClient,
  PROTOCOL_VERSION,
  defineAgent,
  defineSkill,
  defineWorkflow,
} from "../index.js";

declare const process: { env: Record<string, string | undefined> };

const skill = defineSkill({
  id: "dev.skill.p7-example",
  name: "P7 示例 Skill",
  version: "1.0.0",
  description: "用于验证 TypeScript SDK 可以定义、校验和发布组件。",
  instructions: "读取输入文本，输出一句结论和两条可执行建议。",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
  outputSchema: {
    type: "object",
    properties: { summary: { type: "string" } },
    required: ["summary"],
  },
});

const agent = defineAgent({
  id: "dev.agent.p7-example",
  name: "P7 示例 Agent",
  instructions: "基于用户输入执行任务，并按验收条件输出。",
  capabilities: ["dev.skill.p7-example"],
});

const workflow = defineWorkflow({
  id: "dev.workflow.p7-example",
  name: "P7 示例 Workflow",
  steps: [
    { id: "dev.workflow.p7-example.read", capability: "dev.skill.p7-example" },
    { id: "dev.workflow.p7-example.write", capability: "dev.skill.p7-example" },
  ],
});

console.log(
  JSON.stringify(
    {
      protocolVersion: PROTOCOL_VERSION,
      definitions: [skill, agent, workflow].map((item) => ({
        id: item.id,
        type: item.type,
        version: item.version,
      })),
    },
    null,
    2,
  ),
);

if (process.env.AGENTOS_API_KEY) {
  const client = new AgentOSClient({
    baseUrl: process.env.AGENTOS_BASE_URL,
    apiKey: process.env.AGENTOS_API_KEY,
    workspaceId: process.env.AGENTOS_WORKSPACE_ID,
  });
  const protocols = await client.getProtocols();
  const validation = await client.validate(skill);
  console.log(
    JSON.stringify(
      {
        protocols: protocols.protocols.length,
        validationOk: validation.ok,
        migratedVersion: validation.migration.manifest?.version,
      },
      null,
      2,
    ),
  );
}
