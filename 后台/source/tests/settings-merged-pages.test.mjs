import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("手势与快捷键合并成一页，不再各自一个侧栏分类", async () => {
  const settings = await source("app/components/settings-center.tsx");

  assert.match(settings, /"interaction"/);
  assert.match(settings, /<span>手势与快捷键<\/span>/);
  assert.doesNotMatch(settings, /selectTab\("gesture"\)/);
  assert.doesNotMatch(settings, /selectTab\("shortcuts"\)/);

  // 两个区块挂在同一个 interaction 页里，按顺序渲染手势和快捷键
  const interaction = settings.slice(
    settings.indexOf('{tab === "interaction" && ('),
    settings.indexOf('{tab === "shortcuts"'),
  );
  assert.match(interaction, /画布手势/);
  assert.match(interaction, /settings-merged-block/);
  assert.match(interaction, /快捷键/);
});

test("Agent 配置、凭据、插件权限合并成一页", async () => {
  const settings = await source("app/components/settings-center.tsx");

  assert.match(settings, /"agent-ops"/);
  assert.match(settings, /<span>Agent 与权限<\/span>/);
  assert.doesNotMatch(settings, /selectTab\("agent"\)/);
  assert.doesNotMatch(settings, /selectTab\("secrets"\)/);
  assert.doesNotMatch(settings, /selectTab\("plugin-access"\)/);

  const agentOps = settings.slice(
    settings.indexOf('{tab === "agent-ops" && ('),
    settings.indexOf('{tab === "interaction" && ('),
  );
  assert.match(agentOps, /<AgentConfigPanel \/>/);
  assert.match(agentOps, /<McpSecretsPanel \/>/);
  assert.match(agentOps, /<PluginCapabilitiesPanel \/>/);
  assert.match(agentOps, /settings-merged-block/);
});

test("合并页有统一的分块分隔样式", async () => {
  const styles = await source("app/globals.css");
  assert.match(styles, /\.settings-merged-page/);
  assert.match(styles, /\.settings-merged-block \+ \.settings-merged-block/);
});
