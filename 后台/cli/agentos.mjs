#!/usr/bin/env node
/**
 * agentos CLI P7
 *
 * 与 SDK 共用同一套 Package 契约，所有发布/安装都走真实 v2 API。
 */
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  AgentOSClient,
  AgentOSError,
  AgentSessionClient,
  AgentSessionError,
  defineAgent,
  defineApp,
  definePlugin,
  defineSkill,
  defineWorkflow,
  PACKAGE_SCHEMA_VERSION,
  PROTOCOL_VERSION,
} from "../sdk/typescript/dist/index.js";

const HELP = `agentos — Open AI Agent OS P7 CLI

用法:
  agentos init <skill|agent|plugin|app|workflow> <id> [--name 名称] [--dir 目录]
  agentos test [--file agentos.json]
  agentos build [--file agentos.json]
  agentos pack [--file agentos.json]
  agentos sign [--file agentos.json]
  agentos publisher <init|register|status> [--dir .agentos]
  agentos publish [--file agentos.json] [--changelog 说明] [--tags a,b]
  agentos install <packageKey> [--version 1.0.0]
  agentos run <endpointId> [--input '{"text":"你好"}'] [--mode local-first]
  agentos migrate [--file agentos.json]
  agentos dev [--file agentos.json]
  agentos search [query]
  agentos ask <conversationId> <text> [--model 模型id] [--canvas 画布id] [--new]

环境变量:
  AGENTOS_BASE_URL      默认 http://127.0.0.1:3000
  AGENTOS_API_KEY       开发者 API Key（xaos_ 开头）
  AGENTOS_COOKIE        调用 Agent 会话时的登录 Cookie（可选）
  AGENTOS_TOKEN         Bearer Token（可选，与 COOKIE 二选一）
  AGENTOS_WORKSPACE_ID  目标工作区
  AGENTOS_SIGNING_SECRET 签名密钥（可选，默认从环境读取）
`;

function fail(message, code = 1) {
  console.error(`\n✖ ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const [key, rawValue] = token.slice(2).split("=");
    if (rawValue !== undefined) {
      flags[key] = rawValue;
      continue;
    }
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      index += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positionals, flags };
}

function client() {
  return new AgentOSClient({
    baseUrl: process.env.AGENTOS_BASE_URL,
    apiKey: process.env.AGENTOS_API_KEY,
    workspaceId: process.env.AGENTOS_WORKSPACE_ID,
  });
}

function requireClient() {
  if (!process.env.AGENTOS_API_KEY) {
    fail("缺少 AGENTOS_API_KEY。请先在开发者中心创建 API Key，并设置环境变量。");
  }
  if (!process.env.AGENTOS_WORKSPACE_ID) {
    fail("缺少 AGENTOS_WORKSPACE_ID。CLI 不能跨工作区发布。");
  }
  return client();
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function manifestPath(flags) {
  return path.resolve(flags.file ?? "agentos.json");
}

function publisherPath(flags) {
  return path.resolve(flags.dir ?? ".agentos", "publisher.json");
}

async function readPublisher(flags) {
  const file = publisherPath(flags);
  try {
    return { file, publisher: JSON.parse(await fs.readFile(file, "utf8")) };
  } catch (error) {
    fail(`读取 ${file} 失败：${error instanceof Error ? error.message : error}`);
  }
}

async function readManifest(flags) {
  const file = manifestPath(flags);
  try {
    return { file, manifest: JSON.parse(await fs.readFile(file, "utf8")) };
  } catch (error) {
    fail(`读取 ${file} 失败：${error instanceof Error ? error.message : error}`);
  }
}

function normalizeManifest(manifest) {
  return {
    ...manifest,
    schemaVersion: manifest.schemaVersion ?? PACKAGE_SCHEMA_VERSION,
    protocolVersion: manifest.protocolVersion ?? PROTOCOL_VERSION,
    permissions: Array.isArray(manifest.permissions) ? manifest.permissions : [],
    access: manifest.access ?? { scope: "marketplace" },
    contributes: manifest.contributes ?? {},
  };
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function buildDefinition(kind, id, name) {
  const base = {
    id,
    name,
    version: "1.0.0",
    description: `${name} 由 agentos CLI 创建。`,
  };
  if (kind === "skill") {
    return defineSkill({
      ...base,
      instructions: "读取输入并产出可复核结果。",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
      outputSchema: { type: "object", properties: { summary: { type: "string" } } },
    });
  }
  if (kind === "agent") {
    return defineAgent({
      ...base,
      instructions: "执行用户任务，按验收条件输出。",
      capabilities: [],
    });
  }
  if (kind === "plugin") {
    return definePlugin({
      ...base,
      nodes: [
        {
          id: `${id}.tool`,
          title: name,
          description: "插件工具节点。",
          inputSchema: { type: "object" },
          outputSchema: { type: "object" },
        },
      ],
    });
  }
  if (kind === "app") {
    return defineApp(
      { ...base },
      {
        protocol: "agentos.app/v0.1",
        id,
        name,
        version: "1.0.0",
        description: base.description,
        host: "web",
        entry: "builtin:blank",
        window: {
          width: 920,
          height: 680,
          minWidth: 640,
          minHeight: 480,
          resizable: true,
        },
        data: { namespace: id.replace(/[^a-z0-9]+/g, "_"), retentionDays: 30 },
        api: {
          methods: [
            { name: "list", method: "GET", path: "/items" },
            { name: "create", method: "POST", path: "/items" },
            { name: "remove", method: "DELETE", path: "/items/:id" },
          ],
        },
        events: [],
      },
    );
  }
  if (kind === "workflow") {
    return defineWorkflow({
      ...base,
      steps: [
        { id: `${id}.step.read`, capability: "agentos.core.read" },
        { id: `${id}.step.write`, capability: "agentos.core.write" },
      ],
    });
  }
  fail(`未知类型 ${kind}，可用 skill|agent|plugin|app|workflow`);
}

async function cmdInit(args) {
  const { positionals, flags } = args;
  const kind = positionals[0];
  let id = positionals[1];
  if (!kind || !id) fail("用法：agentos init <type> <id>");
  if (!id.includes(".")) id = `dev.${kind}.${id.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+){1,}$/.test(id)) {
    fail("id 只能包含小写字母、数字、点、下划线或连字符，并且至少两段");
  }
  const target = path.resolve(flags.dir ?? id);
  if (fsSync.existsSync(path.join(target, "agentos.json"))) {
    fail(`${target} 已存在 agentos.json，不覆盖已有组件`);
  }
  await fs.mkdir(target, { recursive: true });
  const name = String(flags.name ?? id);
  const manifest = buildDefinition(kind, id, name);
  await writeJson(path.join(target, "agentos.json"), manifest);
  await fs.writeFile(
    path.join(target, "README.md"),
    `# ${name}\n\n由 agentos CLI 创建。\n\n\`\`\`powershell\nagentos test\nagentos build\nagentos pack\nagentos publish\n\`\`\`\n`,
    "utf8",
  );
  console.log(`✓ 已创建 ${kind}: ${id}`);
  console.log(`  目录: ${target}`);
  console.log(`  下一步: cd "${target}" && agentos test`);
}

async function cmdTest(args) {
  const { file, manifest } = await readManifest(args.flags);
  const normalized = normalizeManifest(manifest);
  const issues = [];
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+){1,}$/.test(normalized.id ?? "")) {
    issues.push("manifest/id 格式无效");
  }
  if (!/^\d+\.\d+\.\d+/.test(normalized.version ?? "")) {
    issues.push("manifest/version 不是 SemVer");
  }
  const contributions = normalized.contributes ?? {};
  const count = ["skills", "agents", "workflows", "nodes"].reduce(
    (total, key) => total + (Array.isArray(contributions[key]) ? contributions[key].length : 0),
    0,
  );
  if (count === 0) issues.push("至少需要一个能力贡献");
  if (normalized.access?.scope !== "marketplace") {
    issues.push("发布到 Marketplace 需要 access.scope=marketplace");
  }
  if (issues.length) {
    console.error(`✖ 本地契约检查失败 (${file})`);
    for (const issue of issues) console.error(`  - ${issue}`);
    process.exit(1);
  }
  console.log(`✓ 本地契约检查通过 (${file})`);
  if (!process.env.AGENTOS_API_KEY) {
    console.log("  提示: 未设置 AGENTOS_API_KEY，跳过服务端协议与安全扫描。");
    return;
  }
  const result = await requireClient().validate(normalized);
  console.log(`  协议: ${result.protocol?.protocol?.version ?? "未识别"}`);
  console.log(`  迁移: ${result.migration.changed ? "已迁移" : "无需迁移"}`);
  console.log(`  安全: ${result.security?.risk ?? "unknown"} (${result.security?.score ?? "-"})`);
  if (!result.ok) {
    for (const issue of result.migration.issues) console.error(`  - ${issue}`);
    fail("服务端校验未通过");
  }
  console.log("✓ 服务端校验通过");
}

async function cmdBuild(args) {
  const { file, manifest } = await readManifest(args.flags);
  const normalized = normalizeManifest(manifest);
  const root = path.dirname(file);
  const outDir = path.join(root, "dist");
  await writeJson(path.join(outDir, "manifest.json"), normalized);
  let integrityPayload = canonical(normalized);
  if (process.env.AGENTOS_API_KEY && process.env.AGENTOS_WORKSPACE_ID) {
    const validation = await requireClient().canonicalizeManifest(normalized);
    if (validation.canonicalManifest) integrityPayload = validation.canonicalManifest;
  }
  const integrity = crypto
    .createHash("sha256")
    .update(integrityPayload)
    .digest("hex");
  await writeJson(path.join(outDir, "integrity.json"), {
    algorithm: "sha256",
    integritySha256: integrity,
    packageKey: `${normalized.id}@${normalized.version}`,
    builtAt: new Date().toISOString(),
  });
  console.log(`✓ build 完成: ${path.join(outDir, "manifest.json")}`);
  console.log(`  integrity: ${integrity}`);
}

async function cmdPack(args) {
  const { file, manifest } = await readManifest(args.flags);
  const normalized = normalizeManifest(manifest);
  const root = path.dirname(file);
  const outDir = path.join(root, "dist");
  const candidates = ["agentos.json", "README.md", "dist/manifest.json", "dist/integrity.json"];
  const files = [];
  for (const relative of candidates) {
    const absolute = path.join(root, relative);
    try {
      const stat = await fs.stat(absolute);
      if (!stat.isFile()) continue;
      const content = await fs.readFile(absolute);
      files.push({
        path: relative.replace(/\\/g, "/"),
        bytes: content.length,
        contentBase64: content.toString("base64"),
      });
    } catch {
      // 可选文件不存在时跳过。
    }
  }
  const bundle = {
    bundleVersion: "1.0.0",
    protocolVersion: PROTOCOL_VERSION,
    packageKey: `${normalized.id}@${normalized.version}`,
    manifest: normalized,
    files,
    createdAt: new Date().toISOString(),
  };
  const outFile = path.join(
    outDir,
    `${normalized.id.replace(/[^a-z0-9._-]+/gi, "-")}-${normalized.version}.agentos.json`,
  );
  await writeJson(outFile, bundle);
  console.log(`✓ pack 完成: ${outFile}`);
  console.log(`  文件: ${files.length}，包唯一标识: ${bundle.packageKey}`);
}

async function cmdSign(args) {
  const { file, manifest } = await readManifest(args.flags);
  const { publisher } = await readPublisher(args.flags);
  const privateKey = await fs.readFile(publisher.privateKeyPath, "utf8").catch(() => "");
  if (!privateKey) {
    fail("缺少发布者私钥。请先运行 agentos publisher init，并完成 register。");
  }
  if (!publisher.keyId) {
    fail("发布者尚未登记。请先设置 AGENTOS_API_KEY 后运行 agentos publisher register。");
  }
  const normalized = normalizeManifest(manifest);
  const validation = await requireClient().canonicalizeManifest(normalized);
  if (!validation.canonicalManifest) {
    fail("服务器未能归一化 Manifest，无法生成可验证签名。请先运行 agentos test。");
  }
  const payload = validation.canonicalManifest;
  const signer = crypto.createSign("sha256");
  signer.update(payload, "utf8");
  const signature = signer.sign(privateKey, "base64");
  const signatureFile = path.join(path.dirname(file), "dist", "signature.json");
  await writeJson(signatureFile, {
    algorithm: "ECDSA_P256_SHA256",
    keyId: publisher.keyId,
    publisherKeyId: publisher.keyId,
    publisherId: publisher.publisherId,
    signature,
    packageKey: `${normalized.id}@${normalized.version}`,
    signedAt: new Date().toISOString(),
  });
  console.log(`✓ 签名完成: ${signatureFile}`);
  console.log(`  keyId: ${publisher.keyId}`);
  console.log(`  signature: ${signature.slice(0, 40)}…`);
}

async function cmdPublisherInit(args) {
  const { flags } = args;
  const dir = path.resolve(flags.dir ?? ".agentos");
  const privatePath = path.join(dir, "publisher-private.pem");
  const publicPath = path.join(dir, "publisher-public.pem");
  if (fsSync.existsSync(privatePath) && !flags.force) {
    fail(`${privatePath} 已存在，不覆盖私钥；如确需重建请加 --force`);
  }
  await fs.mkdir(dir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  await fs.writeFile(privatePath, privateKey, { encoding: "utf8", mode: 0o600 });
  await fs.writeFile(publicPath, publicKey, "utf8");
  const slug = String(flags.slug ?? "dev.publisher.local");
  const displayName = String(flags.name ?? "P7 本地发布者");
  await writeJson(path.join(dir, "publisher.json"), {
    slug,
    displayName,
    website: String(flags.website ?? ""),
    contactEmail: String(flags.email ?? ""),
    publicKeyPem: publicKey,
    publicKeyPath: publicPath,
    privateKeyPath: privatePath,
    publisherId: "",
    keyId: "",
    status: "local",
  });
  console.log(`✓ 已生成 ECDSA P-256 发布者密钥`);
  console.log(`  私钥: ${privatePath}`);
  console.log(`  公钥: ${publicPath}`);
  console.log(`  下一步: agentos publisher register`);
}

async function cmdPublisherRegister(args) {
  const { file, publisher } = await readPublisher(args.flags);
  const data = await requireClient().registerPublisher({
    slug: publisher.slug,
    displayName: publisher.displayName,
    website: publisher.website,
    contactEmail: publisher.contactEmail,
    publicKeyPem: publisher.publicKeyPem,
  });
  await writeJson(file, {
    ...publisher,
    publisherId: data.publisher.id,
    keyId: data.key.id,
    fingerprintSha256: data.key.fingerprintSha256,
    status: data.publisher.status,
  });
  console.log(`✓ 发布者已登记: ${data.publisher.slug}`);
  console.log(`  publisherId: ${data.publisher.id}`);
  console.log(`  keyId: ${data.key.id}`);
  console.log(`  状态: ${data.publisher.status}`);
  if (data.publisher.status !== "approved") {
    console.log("  ! 等待系统管理员审核为 approved 后，签名发布才会被接受。");
  }
}

async function cmdPublisherStatus(args) {
  const { publisher } = await readPublisher(args.flags);
  const data = await requireClient().listPublishers();
  const current = data.publishers.find((item) => item.id === publisher.publisherId);
  const key = data.keys.find((item) => item.id === publisher.keyId);
  console.log(`发布者: ${current?.displayName ?? publisher.displayName}`);
  console.log(`  slug: ${current?.slug ?? publisher.slug}`);
  console.log(`  status: ${current?.status ?? publisher.status}`);
  console.log(`  key: ${key?.id ?? publisher.keyId ?? "未登记"}`);
  console.log(`  fingerprint: ${key?.fingerprintSha256 ?? publisher.fingerprintSha256 ?? "—"}`);
}

async function cmdPublish(args) {
  const { flags } = args;
  const { manifest } = await readManifest(flags);
  const normalized = normalizeManifest(manifest);
  const root = path.dirname(manifestPath(flags));
  let signature;
  let publisherKeyId;
  try {
    const signaturePayload = JSON.parse(
      await fs.readFile(path.join(root, "dist", "signature.json"), "utf8"),
    );
    signature = signaturePayload.signature;
    publisherKeyId = signaturePayload.publisherKeyId;
  } catch {
    signature = undefined;
    publisherKeyId = undefined;
  }
  const result = await requireClient().publish(normalized, {
    signature,
    publisherKeyId,
    changelog: String(flags.changelog ?? ""),
    tags: flags.tags ? String(flags.tags).split(",").map((tag) => tag.trim()).filter(Boolean) : [],
  });
  console.log(`✓ 发布成功: ${result.action}`);
  console.log(`  package: ${result.package.id}@${result.package.version}`);
  console.log(`  包唯一标识: ${result.package.packageKey}`);
  console.log(`  Marketplace: ${result.listing.name} / 安装数 ${result.listing.installCount ?? result.listing.installs?.length ?? 0}`);
}

async function cmdInstall(args) {
  const key = args.positionals[0];
  if (!key) fail("用法：agentos install <packageKey> [--version 1.0.0]");
  const result = await requireClient().install(key, args.flags.version);
  console.log(`✓ 安装成功: ${result.action}`);
  console.log(`  ${result.package?.id ?? key}@${result.package?.version ?? ""}`);
}

async function cmdRun(args) {
  const endpointId = args.positionals[0];
  if (!endpointId) fail("用法：agentos run <endpointId> [--input JSON]");
  const raw = args.flags.input ?? "{}";
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    fail("--input 必须是 JSON");
  }
  const result = await requireClient().invokeHybrid(
    endpointId,
    input,
    args.flags.mode,
  );
  console.log(JSON.stringify(result, null, 2));
}

async function cmdMigrate(args) {
  const { file, manifest } = await readManifest(args.flags);
  const result = await client().migrate(manifest);
  const output = manifestPath({ ...args.flags, file: "agentos.migrated.json" });
  await writeJson(output, result.migration.manifest);
  console.log(`✓ 迁移完成: ${result.migration.sourceVersion} → ${result.migration.protocolVersion}`);
  console.log(`  输出: ${output}`);
  for (const warning of result.migration.warnings) console.log(`  ! ${warning}`);
}

async function cmdDev(args) {
  await cmdTest(args);
  const file = manifestPath(args.flags);
  console.log(`\n👀 监听 ${file}，保存后自动重新测试（Ctrl+C 结束）`);
  let timer;
  fsSync.watch(file, () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const nextArgs = {
          positionals: [],
          flags: { ...args.flags, file },
        };
        await cmdTest(nextArgs);
      } catch (error) {
        console.error(`✖ ${error instanceof Error ? error.message : error}`);
      }
    }, 400);
  });
}

async function cmdSearch(args) {
  const query = args.positionals.join(" ");
  const result = await requireClient().listMarketplace(query);
  console.log(`共 ${result.total} 个组件`);
  for (const item of result.items.slice(0, 20)) {
    console.log(
      `- ${item.name} [${item.packageKey}@${item.version}] ★${item.rating} (${item.reviewCount}) 安装 ${item.installCount}`,
    );
  }
}

async function cmdAsk(args) {
  const conversationId = args.positionals.shift();
  const text = args.positionals.join(" ");
  if (!conversationId || !text) fail("用法：agentos ask <conversationId> <text> [--model 模型id] [--canvas 画布id] [--new]");
  const headers = {};
  if (process.env.AGENTOS_COOKIE) headers.cookie = process.env.AGENTOS_COOKIE;
  if (process.env.AGENTOS_TOKEN) headers.authorization = `Bearer ${process.env.AGENTOS_TOKEN}`;
  let wrote = false;
  const client = new AgentSessionClient({
    baseUrl: process.env.AGENTOS_BASE_URL ?? "http://127.0.0.1:3000",
    headers,
    onEvent(event) {
      if (event.method === "event/stream" && event.phase === "delta" && typeof event.text === "string" && event.text) {
        process.stdout.write(event.text);
        wrote = true;
      } else if (event.method === "event/error") {
        console.error(`\n✖ ${String(event.error ?? event.message ?? "Agent 报错")}`);
      }
    },
  });
  const model = args.flags.model;
  const canvasId = args.flags.canvas;
  const startThread = async () => {
    if (!model || !canvasId) fail("会话不存在，首次使用请传 --model 与 --canvas");
    await client.threadStart({ conversationId, model: String(model), canvasId: String(canvasId) });
  };
  if (args.flags.new) {
    await startThread();
  } else {
    try {
      await client.threadRead(conversationId);
    } catch (error) {
      if (error instanceof AgentSessionError && error.code === -32010) await startThread();
      else throw error;
    }
  }
  const outcome = await client.runTurn(conversationId, text);
  if (wrote) process.stdout.write("\n");
  console.log(
    `回合结束：步数 ${outcome?.steps ?? "-"}，Token ${outcome?.usedTokens ?? "-"}` +
      (outcome?.interrupted ? "（已中断）" : outcome?.stopped ? "（已停止）" : ""),
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args.positionals.shift();
  if (!command || command === "--help" || command === "help") {
    console.log(HELP);
    return;
  }
  const table = {
    init: cmdInit,
    test: cmdTest,
    build: cmdBuild,
    pack: cmdPack,
    sign: cmdSign,
    publish: cmdPublish,
    install: cmdInstall,
    run: cmdRun,
    migrate: cmdMigrate,
    dev: cmdDev,
    search: cmdSearch,
    ask: cmdAsk,
    publisher: async (args) => {
      const action = args.positionals.shift();
      if (action === "init") return cmdPublisherInit(args);
      if (action === "register") return cmdPublisherRegister(args);
      if (action === "status") return cmdPublisherStatus(args);
      fail("用法：agentos publisher <init|register|status>");
    },
  };
  const handler = table[command];
  if (!handler) fail(`未知命令 ${command}\n\n${HELP}`);
  try {
    await handler(args);
  } catch (error) {
    if (error instanceof AgentOSError) {
      fail(`${error.message}（HTTP ${error.status}）`);
    }
    fail(error instanceof Error ? error.message : String(error));
  }
}

main();
