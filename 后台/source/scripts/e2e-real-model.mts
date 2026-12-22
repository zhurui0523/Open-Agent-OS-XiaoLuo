/**
 * 小逻真实模型端到端验证脚本（可选复跑，不参与 npm test / gate）。
 * 用法（先确保服务在 127.0.0.1:3000）：
 *   cd 后台\source
 *   node --env-file="..\xiaoluo-server\.env.local" --import tsx scripts\e2e-real-model.mts
 * 可用 XIAOLUO_E2E_MODEL 覆盖模型连接 id，XIAOLUO_E2E_BASE 覆盖服务地址。
 * 流程：以管理员身份走部署实例 /api/v2/brain/agent 真实模型，带参考图 1，
 * 让模型读取 threejs-scene-replicator 技能、写单文件 Three.js 场景、
 * 用服务端 render_screenshot 截图返工并交付。
 * 注意：会消耗外部模型额度；2026-12-20 首跑被网关账户余额不足（insufficient_user_quota）阻断。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { mysqlExecute } from "../app/lib/mysql.ts";

const BASE = process.env.XIAOLUO_E2E_BASE || "http://127.0.0.1:3000";
const USER_ID = "4fa544f5-f37f-4649-8543-f07a1d6b3984";
const CANVAS_ID = "9587fcf8-dcb8-44de-9703-a1c9bd08b496";
const MODEL_ID = process.env.XIAOLUO_E2E_MODEL || "model_804967a0-ac4c-4167-8de4-2fba690d5e9d";
const REF_IMG =
  "C:\\Users\\Zh\\Documents\\xwechat_files\\wxid_lf0l8pmc300421_0233\\temp\\RWTemp\\2026-12\\72b58aaffdf9a7c693dd58a4a374f8e6.jpg";
const LOG_DIR = "D:\\projects\\xiaoluo ai agent OS\\西湖暴雪亭-threejs";
const CONV_ID = `e2e-scene-${Date.now()}`;

function log(...args: unknown[]) {
  const line = `[${new Date().toISOString()}] ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`;
  console.log(line);
  try {
    fs.appendFileSync(path.join(LOG_DIR, "e2e-run.log"), line + "\n");
  } catch {
    /* ignore */
  }
}

async function main() {
  const secret = process.env.ACCESS_TOKEN_SECRET?.trim();
  if (!secret) throw new Error("ACCESS_TOKEN_SECRET missing");
  const now = Math.floor(Date.now() / 1000);
  const sid = crypto.randomUUID();
  const payload = { v: 2, sub: USER_ID, sid, iat: now, exp: now + 3600 };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  const accessToken = `${encoded}.${sig}`;
  const refreshHash = crypto.createHash("sha256").update(crypto.randomBytes(32)).digest("hex");
  const expiresAt = new Date(Date.now() + 7 * 86400_000);
  await mysqlExecute(
    `INSERT INTO xiaoluo_v2_auth_sessions
      (id, user_id, token_hash, expires_at, refresh_token_hash, refresh_expires_at, refresh_rotated_at, device_name, user_agent, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3), ?, ?, ?)`,
    [sid, USER_ID, refreshHash, expiresAt, refreshHash, expiresAt, "e2e-scene", "xiaoluo-e2e", "127.0.0.1"],
  );
  const cookie = `xiaoluo_access=${accessToken}`;
  const baseHeaders: Record<string, string> = {
    Cookie: cookie,
    Origin: BASE,
    Referer: `${BASE}/`,
  };
  log("session ready", { sid, conv: CONV_ID });

  // 1) 触发官方技能市场补种 + 工作区技能落盘（POST 需带可信来源）
  const marketRes = await fetch(`${BASE}/api/v2/brain/skill-market`, { headers: baseHeaders });
  const marketText = await marketRes.text();
  log("skill-market GET", marketRes.status, "has threejs-scene-replicator =", marketText.includes("threejs-scene-replicator"));
  const fsList = await fetch(`${BASE}/api/v2/brain/fs`, {
    method: "POST",
    headers: { ...baseHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "list", path: "skills" }),
  });
  const fsListText = await fsList.text();
  log("fs list skills", fsList.status, "has threejs-scene-replicator =", fsListText.includes("threejs-scene-replicator"), fsListText.slice(0, 200));
  if (!fsListText.includes("threejs-scene-replicator")) {
    const installRes = await fetch(`${BASE}/api/v2/brain/skill-market`, {
      method: "POST",
      headers: { ...baseHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "install",
        publisherId: "xiaoluo-official",
        name: "threejs-scene-replicator",
      }),
    });
    log("skill-market install", installRes.status, (await installRes.text()).slice(0, 300));
  }

  // 2) 先开线程
  await rpc("thread/start", {
    conversationId: CONV_ID,
    canvasId: CANVAS_ID,
    model: MODEL_ID,
    capabilityCatalog: "full",
  });

  // 3) SSE 监听（线程存在后才可连）
  const ac = new AbortController();
  const sseRes = await fetch(`${BASE}/api/v2/brain/agent?conversationId=${encodeURIComponent(CONV_ID)}`, {
    headers: { ...baseHeaders, Accept: "text/event-stream" },
    signal: ac.signal,
  });
  log("sse status", sseRes.status);
  if (!sseRes.ok || !sseRes.body) throw new Error(`SSE failed: ${sseRes.status} ${await sseRes.text()}`);

  let finished = false;
  let finalOutcome: unknown = null;
  const events: any[] = [];
  const parser = (() => {
    let buf = "";
    return (chunk: string) => {
      buf += chunk;
      const out: any[] = [];
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const dataLines = frame
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).replace(/^ /, ""));
        if (!dataLines.length) continue;
        try {
          out.push(JSON.parse(dataLines.join("\n")));
        } catch {
          /* ignore */
        }
      }
      return out;
    };
  })();

  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let streamErr: unknown = null;
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const notif of parser(decoder.decode(value, { stream: true }))) {
          const ev = notif?.params;
          if (!ev) continue;
          events.push(ev);
          if (ev.method === "event/stream" && ev.phase === "delta") continue; // 文本增量太多，折叠
          if (ev.method === "event/ui") {
            const content = typeof ev.content === "string" ? ev.content : JSON.stringify(ev.content);
            log("UI", ev.kind, String(content).slice(0, 500));
            if (ev.kind === "ask" || ev.kind === "question") log("ASK_EVENT", ev);
          } else if (ev.method === "event/approval") {
            log("APPROVAL", ev);
            await rpc("approval/decide", { conversationId: CONV_ID, approvalId: ev.approvalId, approved: true });
          } else if (ev.method === "event/tool-request") {
            log("TOOL_REQUEST", ev);
          } else if (ev.method === "event/error") {
            log("AGENT_ERROR", ev);
          } else if (ev.method === "event/turn") {
            log("TURN", ev.phase, ev.outcome ? JSON.stringify(ev.outcome) : "");
            if (ev.phase === "ended") {
              finished = true;
              finalOutcome = ev.outcome;
              ac.abort();
            }
          }
        }
      }
    } catch (e) {
      streamErr = e;
    }
  })();

  async function rpc(method: string, params: unknown) {
    const res = await fetch(`${BASE}/api/v2/brain/agent`, {
      method: "POST",
      headers: { ...baseHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params }),
    });
    const text = await res.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 500) };
    }
    log("RPC", method, res.status, body?.error ? JSON.stringify(body.error) : JSON.stringify(body?.result ?? body).slice(0, 400));
    if (!res.ok || body?.error) throw new Error(`RPC ${method} failed: ${res.status} ${text.slice(0, 500)}`);
    return body;
  }

  // 4) 发任务（附参考图 1）
  const refB64 = fs.readFileSync(REF_IMG).toString("base64");
  const prompt = [
    "请先用文件工具完整读取技能文件 skills/threejs-scene-replicator/SKILL.md，严格按它的流程执行。",
    "任务：根据我附上的参考图 1（暴雪夜西湖金色双层六角集贤亭、水面金色倒影、远岸树带灯火、斜雪），在你当前的服务端工作区里从零写一个单文件 Three.js 场景（建议目录 westlake-blizzard-pavilion/index.html）。",
    "要求：① 用 CDN importmap + 单文件 HTML（参考图是竖屏 9:16 画幅）；② 写完后必须调用 render_screenshot 工具对 file 截图（同比例竖幅宽高，如 720×1584，waitMs 3000），查看截图与控制台报错；③ 至少返工一次（调整构图/光色/倒影/雪），再截图确认；④ 最终回复中文，列出：最终 HTML 路径、最新截图 renders/... 路径、你实际看到的画面问题与改动、仍存在的不足。",
    "不要向我提问或等待确认，直接动手做完。",
  ].join("\n");
  await rpc("turn/start", {
    conversationId: CONV_ID,
    text: prompt,
    images: [{ mimeType: "image/jpeg", dataUrl: `data:image/jpeg;base64,${refB64}` }],
  });

  const deadline = Date.now() + 14 * 60_000;
  while (!finished && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    if (streamErr && !finished) {
      log("stream error", String(streamErr));
      break;
    }
  }
  if (!finished) {
    log("TIMEOUT -> interrupt");
    await rpc("turn/interrupt", { conversationId: CONV_ID }).catch((e) => log("interrupt err", String(e)));
  } else {
    log("DONE", JSON.stringify(finalOutcome));
  }
  ac.abort();
  await pump.catch(() => {});

  // 5) 拉取线程最终消息
  const read = await rpc("thread/read", { conversationId: CONV_ID });
  const snapshot = read?.result?.snapshot ?? read?.result;
  fs.writeFileSync(path.join(LOG_DIR, `e2e-thread-${CONV_ID}.json`), JSON.stringify(read, null, 2));
  fs.writeFileSync(path.join(LOG_DIR, `e2e-events-${CONV_ID}.json`), JSON.stringify(events, null, 2));
  const msgs: any[] = snapshot?.messages ?? [];
  log("messages count", msgs.length);
  for (const m of msgs) {
    if (m.role === "assistant") {
      const text = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
      if (text && text !== "null") log("ASSISTANT_FINAL", text.slice(0, 2000));
    }
  }
  process.exit(0);
}

main().catch((e) => {
  log("FATAL", e instanceof Error ? e.stack || e.message : String(e));
  process.exit(1);
});