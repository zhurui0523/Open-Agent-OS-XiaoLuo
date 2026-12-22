# agentos CLI

P7 开发者 CLI。发布与安装全部走真实 v2 API，不绕过 Registry。

```powershell
node agentos.mjs --help
node agentos.mjs init skill dev.skill.cli-demo --dir D:\temp\cli-demo
cd D:\temp\cli-demo
node "D:\projects\xiaoluo ai agent OS\后台\cli\agentos.mjs" test
node "D:\projects\xiaoluo ai agent OS\后台\cli\agentos.mjs" build
node "D:\projects\xiaoluo ai agent OS\后台\cli\agentos.mjs" pack
```

发布前设置：

```powershell
$env:AGENTOS_BASE_URL="http://127.0.0.1:3000"
$env:AGENTOS_API_KEY="xaos_..."
$env:AGENTOS_WORKSPACE_ID="7573a7c4-3612-453e-8e3d-2f855cbca2c5"
```

## 可信发布者签名

服务器开启 Package 强制签名后，Marketplace 发布必须由已审核的发布者签名：

```powershell
# 1. 生成 ECDSA P-256 密钥（私钥只留在本地）
node agentos.mjs publisher init --slug dev.publisher.xiaoluo --name "小逻发布者" --email admin@xiaoluo.local

# 2. 用 Developer API Key 登记发布者和公钥；状态为 pending
node agentos.mjs publisher register
node agentos.mjs publisher status

# 3. 系统管理员在 Package 信任中心审核为 approved

# 4. 构建后对服务器归一化 Manifest 签名
node agentos.mjs build
node agentos.mjs sign
node agentos.mjs publish --changelog "首个版本"

# 5. 验证 Marketplace 安装、评价与回滚
node agentos.mjs install dev.skill.cli-demo --version 1.0.0
node agentos.mjs search cli
```

签名文件位于 `dist/signature.json`，包含 `publisherKeyId`、ECDSA P-256 base64 签名和签名时间。服务器用对应的可信发布者公钥验签；未签名或不可信发布者发布的 Package 会被拒绝。
