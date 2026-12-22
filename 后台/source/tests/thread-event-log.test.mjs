// P1-3 验收：append-only 事件流 + 崩溃重建 + 压缩覆盖 + 快照路由接线
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "xiaoluo-thread-"));
process.env.XIAOLUO_THREAD_EVENTS_ROOT = TMP;

const { appendThreadEvents, readThreadEvents, repairThreadEvents, rebuildThread, diffSnapshotEvents, threadEventPath } =
  await import("../app/xiaoluo-brain/lib/brain/event-log.ts");
const { projectRecoveryState } = await import("../app/xiaoluo-brain/lib/brain/recovery.ts");

test.afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

const USER = "u1";
const CONV = "conv-a";

const msg = (role, content) => ({ role, content });

test("事件流 append-only：seq 单调、跨批次接续、读回顺序一致", async () => {
  await appendThreadEvents(USER, CONV, [
    { type: "messages_append", payload: { items: [msg("user", "你好")] } },
  ]);
  await appendThreadEvents(USER, CONV, [
    { type: "messages_append", payload: { items: [msg("assistant", "在的")] } },
    { type: "meta", payload: { usedTokens: 120 } },
  ]);
  const { events, recovered } = await readThreadEvents(USER, CONV);
  assert.equal(events.length, 3);
  assert.deepEqual(events.map((e) => e.seq), [1, 2, 3], "seq 必须单调接续，重启后不能重复");
  assert.equal(recovered, false);
  assert.equal(rebuildThread(events).messages.length, 2);
});

test("并发追加串行化：同一会话多路请求不会分配重复 seq", async () => {
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      appendThreadEvents(USER, "conv-concurrent", [
        { type: "messages_append", payload: { items: [msg("user", "m" + i)] } },
      ]),
    ),
  );
  const { events } = await readThreadEvents(USER, "conv-concurrent");
  assert.equal(events.length, 20);
  assert.deepEqual(
    events.map((e) => e.seq),
    Array.from({ length: 20 }, (_, i) => i + 1),
    "并发追加后 seq 仍必须严格连续且唯一",
  );
});

test("崩溃恢复：末行写了一半也能读出前面的事件，并标记 recovered", async () => {
  const file = threadEventPath(USER, "conv-crash");
  await appendThreadEvents(USER, "conv-crash", [
    { type: "messages_append", payload: { items: [msg("user", "第一条")] } },
    { type: "messages_append", payload: { items: [msg("assistant", "第二条")] } },
  ]);
  // 模拟进程被强杀：末行只写进一半
  const broken = readFileSync(file, "utf8") + '{"seq":3,"ts":1,"type":"messages_append","payload":{"items":[{"role":"user","content":"第三';
  writeFileSync(file, broken, "utf8");

  const { events, recovered, skippedLines } = await readThreadEvents(USER, "conv-crash");
  assert.equal(recovered, true, "半份末行必须被识别为已恢复状态");
  assert.equal(skippedLines, 1);
  assert.equal(events.length, 2, "前面完整的事件一条都不能丢");
  assert.equal(rebuildThread(events).messages[1].content, "第二条");
});

test("事件修复：清除损坏行并原子重写，完整事件与 seq 原样保留", async () => {
  const conv = "conv-repair";
  const file = threadEventPath(USER, conv);
  await appendThreadEvents(USER, conv, [
    { type: "messages_append", payload: { items: [msg("user", "第一条")] } },
    { type: "messages_append", payload: { items: [msg("assistant", "第二条")] } },
  ]);
  writeFileSync(file, readFileSync(file, "utf8") + '{"seq":3,"bad"\n' + '{"seq":4,"ts":1,"type":"meta","payload":{"usedTokens":9}}\n', "utf8");
  // 故意夹入一条结构不完整但能解析的 JSON
  writeFileSync(file, readFileSync(file, "utf8") + '{"seq":5,"type":"meta"}\n', "utf8");

  const result = await repairThreadEvents(USER, conv);
  assert.equal(result.changed, true);
  assert.equal(result.removedLines, 2);
  assert.equal(result.keptLines, 3);
  const after = await readThreadEvents(USER, conv);
  assert.equal(after.recovered, false, "修复后不应再报损坏行");
  assert.equal(after.skippedLines, 0);
  assert.deepEqual(after.events.map((e) => e.seq), [1, 2, 4]);
  assert.equal(rebuildThread(after.events).usedTokens, 9);
  // 再修一次没有坏行：幂等返回 changed=false
  const again = await repairThreadEvents(USER, conv);
  assert.equal(again.changed, false);
  assert.equal(again.removedLines, 0);
});

test("压缩用 messages_replace 覆盖：重建后是压缩后的列表，旧消息不再残留", async () => {
  await appendThreadEvents(USER, "conv-zip", [
    { type: "messages_append", payload: { items: [msg("user", "A"), msg("assistant", "B")] } },
  ]);
  await appendThreadEvents(USER, "conv-zip", [
    {
      type: "messages_replace",
      payload: { items: [msg("system", "摘要：老板要 A"), msg("user", "继续")], reason: "compaction" },
    },
  ]);
  const rebuilt = rebuildThread((await readThreadEvents(USER, "conv-zip")).events);
  assert.equal(rebuilt.messages.length, 2);
  assert.equal(rebuilt.messages[0].role, "system");
  assert.equal(rebuilt.messages[0].content, "摘要：老板要 A");
  assert.equal(rebuilt.lastCompactionAt, 2);
});

test("快照 diff：纯追加只写增量，压缩/改写写整份替换，元数据单独记", () => {
  const prev = { messages: [msg("user", "A"), msg("assistant", "B")], usedTokens: 10, interrupted: false };
  const appended = diffSnapshotEvents(prev, {
    messages: [msg("user", "A"), msg("assistant", "B"), msg("user", "C")],
    usedTokens: 30,
    interrupted: false,
  });
  assert.deepEqual(appended.map((d) => d.type), ["messages_append", "meta"]);
  assert.equal(appended[0].payload.items.length, 1, "纯追加只带增量，不能每次重写全文");
  assert.equal(appended[1].payload.usedTokens, 30);

  const compacted = diffSnapshotEvents(prev, {
    messages: [msg("system", "摘要")],
    usedTokens: 30,
    interrupted: true,
  });
  assert.deepEqual(compacted.map((d) => d.type), ["messages_replace", "meta"]);
  assert.equal(compacted[0].payload.reason, "compaction");
  assert.equal(compacted[1].payload.interrupted, true);
});

test("中断标记：后续正常回合写入 interrupted=false 后，重建与恢复投影都不再显示已中断", async () => {
  const first = diffSnapshotEvents(
    { messages: [msg("user", "A")], usedTokens: 1, interrupted: false },
    { messages: [msg("user", "A"), msg("assistant", "（已中断）")], usedTokens: 2, interrupted: true },
  );
  await appendThreadEvents(USER, "conv-interrupt", first);
  const rebuilt1 = rebuildThread((await readThreadEvents(USER, "conv-interrupt")).events);
  assert.equal(rebuilt1.interrupted, true, "中断轮应标记 interrupted=true");

  const second = diffSnapshotEvents(
    { messages: rebuilt1.messages, usedTokens: 2, interrupted: true },
    { messages: [...rebuilt1.messages, msg("user", "继续"), msg("assistant", "已修复完成")], usedTokens: 3, interrupted: false },
  );
  await appendThreadEvents(USER, "conv-interrupt", second);
  const events = (await readThreadEvents(USER, "conv-interrupt")).events;
  const rebuilt2 = rebuildThread(events);
  assert.equal(rebuilt2.interrupted, false, "续跑正常完成后必须清掉中断标记");
  const recovery = projectRecoveryState(events, { messages: rebuilt2.messages, interrupted: false });
  assert.equal(recovery.interrupted, false);
  assert.notEqual(recovery.status, "interrupted");
});

test("UI 事件流：首次整份播种、之后只记变化、删除按 id 生效，重建与快照一致", async () => {
  const uiA = { id: "m1", kind: "user", content: "你好" };
  const uiB = { id: "m2", kind: "assistant", content: "在的" };
  const seeded = diffSnapshotEvents(
    { messages: [], uiMessages: [] },
    { messages: [], uiMessages: [uiA] },
  );
  assert.deepEqual(seeded.map((d) => d.type), ["ui_replace"], "没有 UI 历史时先整份播种");
  await appendThreadEvents(USER, "conv-ui", seeded);

  const grown = diffSnapshotEvents(
    { uiMessages: [uiA] },
    { uiMessages: [uiA, uiB] },
    { uiTimeline: true },
  );
  assert.deepEqual(grown.map((d) => d.type), ["ui_upsert"]);
  assert.equal(grown[0].payload.items.length, 1, "只记新增的那一条，不重写整份");
  await appendThreadEvents(USER, "conv-ui", grown);

  const edited = diffSnapshotEvents(
    { uiMessages: [uiA, uiB] },
    { uiMessages: [{ ...uiA, content: "你好（已编辑）" }, uiB] },
    { uiTimeline: true },
  );
  assert.equal(edited[0].type, "ui_upsert");
  assert.equal(edited[0].payload.items[0].id, "m1", "改过的卡片按 id 原位替换");

  const rebuilt = rebuildThread((await readThreadEvents(USER, "conv-ui")).events);
  assert.equal(rebuilt.uiEventCount, 2);
  assert.deepEqual(rebuilt.uiMessages.map((m) => m.id), ["m1", "m2"]);
  assert.equal(rebuilt.uiMessages[1].content, "在的");

  const swapped = diffSnapshotEvents(
    { uiMessages: [uiA, uiB] },
    { uiMessages: [uiA, { id: "m3", kind: "assistant", content: "换了一条" }] },
    { uiTimeline: true },
  );
  assert.equal(swapped[0].type, "ui_upsert");
  assert.deepEqual(swapped[0].payload.removed, ["m2"], "同长度换条目要记删除 id");

  const shrunk = diffSnapshotEvents(
    { uiMessages: [uiA, uiB] },
    { uiMessages: [uiB] },
    { uiTimeline: true },
  );
  assert.equal(shrunk[0].type, "ui_replace", "列表变短直接整份覆盖，不猜哪条被删");
});

test("UI 无 id 或列表变短时退回整份覆盖，不做增量猜测", () => {
  const noId = diffSnapshotEvents(
    { uiMessages: [{ content: "a" }, { content: "b" }] },
    { uiMessages: [{ content: "a" }, { content: "b" }, { content: "c" }] },
    { uiTimeline: true },
  );
  assert.equal(noId[0].type, "ui_replace", "没有稳定 id 不能做增量");

  const shrunk = diffSnapshotEvents(
    { uiMessages: [{ id: "1" }, { id: "2" }, { id: "3" }] },
    { uiMessages: [{ id: "3" }, { id: "1" }] },
    { uiTimeline: true },
  );
  assert.equal(shrunk[0].type, "ui_replace", "列表变短/重排时整份覆盖最稳");
});

test("路由接线：事件流恢复带 UI，写盘前先判断 UI 时间线，本地存储只在服务端失败时兜底", () => {
  const route = readFileSync(
    new URL("../app/api/v2/chat/[conversationId]/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(route, /body\.uiMessages = rebuilt\.uiMessages/);
  assert.match(route, /body\.uiFromEvents = true/);
  assert.match(route, /\{ uiTimeline \}/);
  assert.match(route, /appendThreadEvents\(user\.id, conversationId, drafts\)/);
  assert.match(route, /diffSnapshotEvents/);
  assert.ok(
    route.indexOf("appendThreadEvents") < route.indexOf('fs.writeFile(file, snapshotText'),
    "必须先追加事件再写快照，否则崩在中间会丢尾部",
  );
  assert.match(route, /uiMessages: undefined/, "UI 进事件流后，快照不再复制一份消息流");
  assert.match(route, /rebuildThread\(events\)/);
  assert.match(route, /rebuiltFromEvents: true/);
  const api = readFileSync(new URL("../app/xiaoluo-brain/lib/brain/api.ts", import.meta.url), "utf8");
  assert.match(api, /persisted = resp\.ok/);
  assert.match(api, /if \(!persisted\)/, "localStorage 只能作为上报失败后的兜底");
});

