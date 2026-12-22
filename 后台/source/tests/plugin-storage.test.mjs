import assert from "node:assert/strict";
import test from "node:test";
import { serializePackage } from "../app/lib/registry-serialization.ts";
import { pluginStoragePaths } from "../app/lib/plugin-storage.ts";

const manifest = {
  schemaVersion: "2.0",
  id: "xiaoluo.plugin.demo",
  name: "演示插件",
  version: "1.0.0",
  type: "plugin",
  access: { scope: "personal" },
  source: {
    kind: "local-dir",
    path: "D:/projects/演示",
    bundlePath: "plugins/xiaoluo.plugin.demo/source",
  },
  runtime: { type: "sandbox-ui", entry: "/api/v2/packages/runtime/static/ws/demo/1.0.0/abc/_root" },
  contributes: { panels: [{ id: "p", title: "演示", entry: "/index.html" }] },
};

const row = {
  id: "pkg_1",
  packageKey: "xiaoluo.plugin.demo",
  name: "演示插件",
  version: "1.0.0",
  description: "",
  packageType: "plugin",
  runtimeType: "sandbox-ui",
  runtimeUrl: manifest.runtime.entry,
  permissionsJson: "[]",
  enabled: true,
  lifecycleState: "active",
  healthStatus: "healthy",
  trustState: "reviewed",
  integritySha256: "abc123",
  installedAt: new Date(),
  updatedAt: new Date(),
  createdBy: "user_1",
  workspaceId: "ws_1",
  manifestJson: JSON.stringify(manifest),
};

test("插件序列化带出源码 / 运行程序 / 安装包三处落点", () => {
  const item = serializePackage(row, { userId: "user_1" });
  assert.ok(item.storage, "应返回 storage");
  assert.equal(item.storage.source, "D:/projects/演示");
  assert.match(item.storage.build, /prepared-static-packages/);
  assert.match(item.storage.build, /abc123/);
  assert.match(item.storage.artifact, /storage/);
  assert.match(item.storage.artifact, /xiaoluo\.plugin\.demo/);
});

test("技能不返回 storage（没有构建产物）", () => {
  const skillRow = { ...row, packageType: "skill" };
  const item = serializePackage(skillRow, { userId: "user_1" });
  assert.equal(item.storage, undefined);
});

test("没有源码登记时，source 落在数据根 plugins/<key>/source", () => {
  const paths = pluginStoragePaths({ packageKey: "xiaoluo.plugin.demo" });
  assert.match(paths.source, /data[\\/]plugins[\\/]xiaoluo\.plugin\.demo[\\/]source$/);
  assert.equal(paths.build, undefined);
});
