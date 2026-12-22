# Open AI Agent OS Python SDK

P7 Python SDK，仅依赖标准库。

## 运行示例

```powershell
cd "D:\projects\xiaoluo ai agent OS\后台\sdk\python"
python examples\quickstart.py
```

带 API Key：

```powershell
$env:AGENTOS_API_KEY="xaos_..."
$env:AGENTOS_WORKSPACE_ID="..."
$env:AGENTOS_BASE_URL="http://127.0.0.1:3000"
python examples\quickstart.py
```

## 能力

- `define_skill` / `define_agent` / `define_plugin` / `define_app` / `define_workflow` / `define_tool`
- `AgentOSClient`：协议、校验、发布、Marketplace、回滚、混合调用
- `test_manifest`：本地契约级测试
