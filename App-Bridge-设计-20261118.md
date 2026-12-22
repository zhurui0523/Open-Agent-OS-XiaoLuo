# App Bridge 软件适配器层 —— 设计说明

日期：2026-11-18

## 1. 目标

让 AI 通过对话控制本机开源软件（FreeCAD、Blender、Inkscape、OBS 等），而不是为每个软件单独写一套硬编码流程。

App Bridge 的职责：

- 发现本机已安装的软件适配器
- 把软件能力暴露成带参数 schema 的结构化工具
- 校验参数、限制超时、回收产物
- 保持软件状态（模型/工程文件）跨多次对话调用

插件台仍然是可视化面板；真正执行控制在 App Bridge 层。

## 2. 架构

```text
对话 / AI Brain
      │ app_bridge(action=list/call)
      ▼
App Bridge 注册表
      │ 校验 adapter / tool / args
      ▼
适配器进程（独立进程）
      │ FreeCAD Python API / Blender bpy / CLI
      ▼
模型文件与产物
      │ 回流对话与画布
      ▼
用户
```

## 3. 目录约定

```text
后台/
  source/
    adapters/
      freecad/
        adapter.json
        adapter.py
   xiaoluo-server/
    adapters/                 # 部署后的内置适配器
    .data/app-bridge/
      adapters/               # 用户安装适配器（同 id 覆盖内置）
      sessions/
        <conversationId>/
          freecad/
            model.FCStd
            model.stl
```

适配器 id 只允许小写字母、数字、横线；一个目录一个适配器。

## 4. 适配器清单

```json
{
  "id": "freecad",
  "name": "FreeCAD",
  "runtime": "exec",
  "commandCandidates": ["FreeCADCmd", "freecadcmd"],
  "entry": "adapter.py",
  "timeoutMs": 120000,
  "tools": [
    {
      "name": "create_box",
      "description": "创建一个长方体",
      "inputSchema": {
        "type": "object",
        "properties": {
          "length": { "type": "number" },
          "width": { "type": "number" },
          "height": { "type": "number" }
        },
        "required": ["length", "width", "height"],
        "additionalProperties": false
      },
      "risk": "write"
    }
  ]
}
```

`runtime`：

- `python`：用系统 Python 启动 `entry`
- `exec`：用 `commandCandidates` 里第一个存在的可执行文件启动 `entry`，适合 `FreeCADCmd`、`blender`

## 5. 调用协议

App Bridge 把请求写入会话目录的临时 JSON，并通过环境变量交给适配器：

```text
XIAOLUO_APP_REQUEST  请求文件路径
XIAOLUO_APP_ARTIFACTS 产物目录
XIAOLUO_APP_SESSION  会话 id
```

请求：

```json
{
  "id": "uuid",
  "tool": "create_box",
  "args": { "length": 100, "width": 60, "height": 20 },
  "context": {
    "conversationId": "conversation_xxx",
    "workspaceId": "workspace_xxx",
    "sessionId": "conversation_xxx"
  },
  "artifactsDir": "…/sessions/xxx/freecad"
}
```

响应只允许一行 JSON：

```json
{
  "ok": true,
  "result": "已创建长方体 …",
  "artifacts": [
    { "name": "model.stl", "path": "model.stl", "kind": "model" }
  ]
}
```

失败：

```json
{ "ok": false, "error": "…", "artifacts": [] }
```

产物路径必须是 `artifactsDir` 内的相对路径，App Bridge 会做越界检查。

## 6. AI 工具

对话侧只注册一个工具 `app_bridge`：

```json
{ "action": "list" }
{ "action": "call", "adapter": "freecad", "tool": "create_box", "args": { "length": 100, "width": 60, "height": 20 } }
```

`list` 返回本机真实可用的软件、工具、必填参数；软件未安装时明确标记不可用。AI 不允许绕过注册表执行任意命令。

## 7. 已落地内容

- `app/lib/app-bridge.ts`：适配器发现、manifest 校验、参数校验、独立进程执行、超时、产物边界
- `app/api/v2/apps/adapters/route.ts`：列出适配器
- `app/api/v2/apps/call/route.ts`：调用适配器
- `xiaoluo-brain/lib/brain/chat-tools.ts`：新增 `app_bridge` 工具
- `xiaoluo-brain/lib/brain/chat-agent.ts`：`app_bridge` 执行分支
- `adapters/freecad/`：FreeCAD 适配器与 `create_box / list_objects / export_model / status`
- 部署时把 `source/adapters` 复制到 `xiaoluo-server/adapters`

当前本机未检测到 FreeCAD 或 Blender，因此 `app_bridge list` 会把 FreeCAD 标为不可用；安装 FreeCAD 后无需改代码即可启用。

## 8. 安装 FreeCAD 后验证

1. 确认 `FreeCADCmd` 在 PATH 中，或位于 `C:\Program Files\FreeCAD 1.1\bin\FreeCADCmd.exe`
2. 对话里让 AI 执行：
   - `app_bridge list`
   - `app_bridge call freecad status`
   - 创建 100×60×20 长方体
   - 导出 STL
3. 文件应在 `.data/app-bridge/sessions/<conversationId>/freecad/` 下

## 9. 安全边界

- 不开放 `shell.exec`，AI 只能调用适配器声明过的工具
- 每个工具必须提供 JSON schema，必填与类型不匹配直接拒绝
- 独立进程 + 超时；不共享宿主环境变量中的敏感凭据
- 产物只能写会话目录
- 删除、覆盖等 `risk=destructive` 工具后续接入二次确认

## 10. 后续阶段

### 第二阶段：Blender / Inkscape

Blender 用 `blender --background --python adapter.py`，Inkscape 用 CLI。协议不变。

### 第三阶段：插件台可视化

插件面板调用同一组 `/api/v2/apps/*`，展示参数、历史、产物预览；不再自己直接控制软件。

### 第四阶段：会话级持久进程

当前每次调用独立进程，靠工程文件保存状态。复杂 CAD 连续操作可升级为常驻适配器进程 + JSON-RPC，减少反复加载模型的耗时。

## 11. 非目标

- 不为每个软件写一套独立 UI
- 不承诺没有 API/CLI 的闭源软件也能稳定控制
- 不让 AI 直接执行任意 shell 或任意 Python 脚本
