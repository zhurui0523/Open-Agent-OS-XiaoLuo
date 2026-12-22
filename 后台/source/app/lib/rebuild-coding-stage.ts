/**
 * 七站第⑤站：真实编程会话执行器。
 *
 * 不走 document 文本节点，也不把代码贴在 Markdown 里等人拆。
 * 这里直接装配一个 ChatAgent，让它在工作区 `rebuild/<canvasId>/05-code` 下真实读写、真实跑测试，
 * 再把会话里落过盘的文件读回来，交给 rebuild-artifacts 写成 05-code/ 产物。
 */

import { createChatAgent } from "../xiaoluo-brain/lib/brain/agent-host";
import {
  createServerPorts,
  type ServerPortsOptions,
} from "../xiaoluo-brain/lib/brain/server-ports";
import type { PermissionMode } from "../xiaoluo-brain/lib/brain/agent-wire";
import type { ChatMessage } from "../xiaoluo-brain/lib/brain/types";
import type { KernelNodeOutput } from "../types";
import { extractRebuildCodeFiles } from "./rebuild-artifacts";
import { rebuildContractPrompt, rebuildOutputContract } from "./rebuild-contracts";

export type RebuildCodingStageInput = {
  runId: string;
  canvasId: string;
  userId: string;
  modelId: string;
  permissionMode?: PermissionMode;
  /** 用户在七站任务里写的原始目标 */
  intent?: string;
  /** 第①–④站产出拼好的上游上下文 */
  upstream: string;
  /** 节点自带的提示词（模板里已经写了第⑤站职责） */
  nodePrompt?: string;
};

type RebuildCodingFile = {
  path: string;
  language: string;
  content: string;
  bytes: number;
  lines: number;
};

function guessLanguage(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "tsx",
    js: "javascript",
    jsx: "jsx",
    mjs: "javascript",
    cjs: "javascript",
    json: "json",
    md: "markdown",
    html: "html",
    css: "css",
    scss: "scss",
    py: "python",
    rs: "rust",
    go: "go",
    java: "java",
    yml: "yaml",
    yaml: "yaml",
    sh: "shell",
    ps1: "powershell",
    sql: "sql",
  };
  return map[ext] ?? "text";
}

function normalizeRelPath(path: string, codeRoot: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const root = codeRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized.startsWith(root + "/")) return normalized.slice(root.length + 1);
  return normalized;
}

function lineCount(content: string): number {
  if (!content) return 0;
  return content.split(/\r?\n/).length;
}

function lastAssistantText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== "assistant") continue;
    if (typeof message.content === "string" && message.content.trim()) return message.content;
  }
  return "";
}

function buildStagePrompt(input: RebuildCodingStageInput, codeRoot: string): string {
  const contract = rebuildContractPrompt(rebuildOutputContract(5));
  return [
    input.nodePrompt?.trim() || "执行七站第⑤站：按第④站规格真实重开发。",
    "",
    `用户原始目标：${input.intent?.trim() || "（未提供，按上游规格执行）"}`,
    `代码根目录（相对工作区，必须真实落盘到这里）：${codeRoot}`,
    "",
    "上游①–④站产出（功能树 / 原型 / 设计 Token / 规格与行为用例）：",
    input.upstream.trim().slice(0, 100000) || "（上游为空）",
    "",
    "执行要求：",
    `1. 先 list_dir/read_file 看 ${codeRoot} 是否已有文件；没有就建，不要覆盖无关目录。`,
    `2. 所有源码、package.json、入口、测试都必须用 write_file 真实写到 ${codeRoot} 下，禁止只把代码贴在回复里。`,
    `3. 至少写一个可执行的行为测试；有 package.json 就必须写 test 脚本。`,
    `4. 写完必须用 run_command 在 ${codeRoot} 下跑测试/构建（npm test、npm run build 或等价命令），把退出码和输出摘要记下来。失败就继续修，直到通过或明确写清阻塞原因。`,
    "5. 不复用原件受限代码或素材；依赖替换、宿主口映射按第④站契约实现。",
    "6. 最终回复只写中文摘要，必须包含下面三个章节。",
    "",
    contract,
  ].join("\n");
}

/**
 * 执行第⑤站。返回的 `data.files` 是已落盘文件的全文快照，
 * `rebuild-artifacts` 会优先用它，而不是再从 Markdown 里拆代码。
 */
export async function executeRebuildCodingStage(
  input: RebuildCodingStageInput,
): Promise<KernelNodeOutput> {
  if (!input.canvasId.trim()) throw new Error("第⑤站缺少 canvasId，无法确定代码目录");
  const codeRoot = `rebuild/${input.canvasId}/05-code`;
  const uiEvents: Array<{ kind: string; content: string }> = [];
  const posts: ServerPortsOptions["emitUi"] = (kind, content) => {
    if (uiEvents.length < 80) uiEvents.push({ kind, content });
  };

  const ports = createServerPorts({
    userId: input.userId,
    conversationId: `rebuild:${input.runId}:05`,
    canvasId: input.canvasId,
    modelId: input.modelId,
    permissionMode: input.permissionMode ?? "default",
    emitUi: posts,
    requestApproval: async () => true,
    requestHostTool: async (port, call) => {
      throw new Error(`自动七站流水线没有宿主通道：${port}.${call}`);
    },
    hostTools: [],
    mcpTools: [],
    getHostModelVision: () => false,
    getTaskTitle: () => "七站第⑤站·真实重开发",
    auditApproval: (entry) => {
      if (uiEvents.length < 80) {
        uiEvents.push({
          kind: "approval",
          content: `${entry.scope}:${entry.subject} → ${entry.ok ? "批准" : "拒绝"}`,
        });
      }
    },
  });

  if (!ports.fs) throw new Error("第⑤站编程会话缺少文件系统端口");

  const agent = createChatAgent(
    {
      ports,
      model: input.modelId,
      conversationId: `rebuild:${input.runId}:05`,
      config: {
        maxStepsPerTurn: 120,
        tokenBudgetSoft: 200000,
        tokenBudgetHard: 400000,
        stuckThreshold: 2,
        contextBudget: 180000,
        maxCompactsPerTurn: 3,
        maxToolResultChars: 8000,
        turnWallClockSoftMs: 20 * 60_000,
        turnWallClockHardMs: 40 * 60_000,
      },
      localExecution: true,
      systemPrompt: [
        "你是小逻七站流水线的第⑤站编程代理。",
        "你的任务不是写说明书，而是在当前工作区里真实创建可运行代码。",
        "文件只能用 write_file 落到指定代码根目录；命令必须带 cwd 指到代码根目录；失败要自己修。",
        "不要向用户反问，不要声称“已完成”而没有真实文件和退出码。",
      ].join("\n"),
    },
  );

  const outcome = await agent.reply(buildStagePrompt(input, codeRoot));
  const state = agent.serialize();
  const replyText = lastAssistantText(state.messages);

  const recorded = state.codingSession?.files ?? [];
  const files: RebuildCodingFile[] = [];
  for (const path of recorded) {
    const rel = normalizeRelPath(path, codeRoot);
    if (!rel || rel.startsWith("..") || rel.startsWith(".xiaoluo-code/")) continue;
    try {
      const read = await ports.fs.readFile(`${codeRoot}/${rel}`);
      const content = read.content ?? "";
      files.push({
        path: rel,
        language: guessLanguage(rel),
        content,
        bytes: Buffer.byteLength(content, "utf8"),
        lines: lineCount(content),
      });
    } catch {
      // 会话记录里有、磁盘上没有：不补空文件，避免把删除过的文件又写回来
    }
  }

  // 模型没走 write_file（少见）：从回复里的文件块兜底拆一次，仍然落到 05-code/
  if (files.length === 0 && replyText) {
    for (const parsed of extractRebuildCodeFiles(replyText)) {
      const rel = normalizeRelPath(parsed.name, codeRoot);
      if (!rel || rel.startsWith("..")) continue;
      files.push({
        path: rel,
        language: guessLanguage(rel),
        content: parsed.content,
        bytes: Buffer.byteLength(parsed.content, "utf8"),
        lines: lineCount(parsed.content),
      });
    }
  }

  const verify = state.codingSession?.lastVerify;
  const fileList = files
    .map((file) => `- ${file.path}（${file.lines} 行 / ${file.bytes} B）`)
    .join("\n");

  let text = replyText.trim();
  if (!text.includes("## 文件清单")) {
    text = [
      text,
      "",
      "## 文件清单",
      fileList || "（没有捕获到落盘文件）",
      "",
      "## 自验收",
      verify
        ? `- 命令：${verify.command}\n- 退出码：${verify.exitCode}\n- 摘要：${verify.summary}`
        : "- 没有捕获到自动验收命令，需第⑥站补跑",
    ]
      .filter(Boolean)
      .join("\n");
  }

  const output: KernelNodeOutput = {
    type: "document",
    text,
    executor: `rebuild:coding-session:${input.modelId}`,
    data: {
      stage: 5,
      executionMode: "coding-session",
      codeRoot,
      files,
      verify: verify ?? null,
      codingSession: state.codingSession
        ? {
            repoPath: state.codingSession.repoPath,
            files: state.codingSession.files,
            verifyCommand: state.codingSession.verifyCommand ?? null,
            turns: state.codingSession.turns,
          }
        : null,
      uiEvents,
      usedTokens: outcome.usedTokens,
      steps: outcome.steps,
      interrupted: outcome.interrupted ?? false,
      budgetExhausted: outcome.budgetExhausted ?? false,
    },
  };
  return output;
}
