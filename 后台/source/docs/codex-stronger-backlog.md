# Codex 比小逻更强的地方（逐个攻克清单）

口径：只列「Codex 有、小逻没有，或明显更浅」的能力。判定依据是两边源码，不是文档旧结论。
Codex 侧证据：`codex-rs`（commit `69231e1`，本机路径见文末）。小逻侧证据：本轮实测代码位置。

---

## 总表（按建议攻克顺序）

| # | 维度 | Codex 证据 | 小逻现状 | 差距性质 | 成本 | 建议 |
|---|---|---|---|---|---|---|
| 1 | 结构化补丁语义 | `apply_patch` 223 处引用；`@@` 上下文 hunk 格式 | `edit_file` 多 hunk + 三级容错；**已补 `apply_patch`**：`@@` 上下文锚点 + 一次 update/add/delete 多文件 | ✅ 已攻克（2026-11-16） | 低–中 | 已交付，见下 |
| 2 | 生命周期 hooks 事件面 | 独立 `hooks` crate：`engine/{discovery,dispatcher,command_runner}`、`events/permission_request`、`config_rules` | 原有 PreToolUse + Post 验收 + 技能 `verify`；**已补** `session_start` / `session_end` / `user_prompt_submit` / `permission_request` 四个事件 + 外部命令 runner + 解析/匹配抽成 `hooks.ts` | ✅ 已攻克（2026-11-16） | 低 | 已交付，见下 |
| 3 | 终端 PTY 完整交互 | 独立 crate `utils/pty`（跨平台 portable-pty） | 原为管道会话（isatty=false）；**已补** `pty-adapter`：node-pty 惰性加载 + ConPTY/openpty + 装不上时如实降级并回流原因 | ✅ 已攻克（真机端到端待验） | 中 | 见下方边界 |
| 4 | 子 Agent 可写 / 并行 | `spawn_agent` 27 处引用，可写、可并行 | 原只读、单任务；**已补** `tasks` 并行只读（最多 3）+ `canWrite`（宿主显式开写权限，写任务串行），改动登记回主线程 | ✅ 已攻克（并行仅只读） | 中 | 见下方边界 |
| 5 | MCP 企业级认证 | `rmcp-client` 里 `client_credentials` 4 处、`token_exchange` 12 处、重试退避 | 原有公开客户端 + PKCE + 刷新 + 401 重试一次；**已补**机密客户端（basic/post）+ `client_credentials` + RFC 8693 `token_exchange` + token 端点重试背压，secret 不落盘 | ✅ 代码已补齐（真实 IdP 未验） | 中 | 见下方边界 |
| 6 | POSIX 内核级沙箱 | `landlock` 191 处、seatbelt | 只有 Windows MIC-low；POSIX / AppContainer 未开工 | 仅跨平台场景需要；本机只用 Windows | 大（要 Linux/macOS 真机 + CI 矩阵） | **不做**（2026-11-21 决定：无 Linux/macOS 使用场景，不为对齐而写空壳） |

---

## 逐项：差在哪、怎么改、怎么验收

### 1. 结构化补丁语义 — ✅ 已攻克（2026-11-16）

**Codex 怎么做的**：`apply_patch` 用 `*** Begin Patch` + `*** Update File` + `@@` 上下文行描述改动，只传"上下文 + 增删行"。大文件只发几十行，不用整份回传；上下文对不上就整体拒绝，不会误改到别处。

**小逻现状**：`edit_file` 走 `oldText → newText` 的整串替换，多 hunk 一次落地，`patch.ts` 已有 exact / trailing / trimmed 三级匹配。能做，但：
- 改 2000 行文件里 3 处，模型仍要抄整段原文（token 高）；
- 没有"上下文锚点"，长段重复文本（比如多个 `return null;`）只能靠整串唯一性，容易撞车；
- 不能一个调用里同时 update + add + delete 文件。

**改法**（不换工具名，加一个入口，避免破坏既有 prompt/白名单）：
1. `patch.ts` 增加 `applyContextPatch(source, hunks)`：解析 `@@` 锚点 + 上下文行，按行匹配定位，命中要求"上下文逐行相等"，否则整批不落地；
2. 新增工具 `apply_patch`（`chat-tools.ts` 注册，走同一套 `fs` 口与只读目录/删除双锁检查），支持 `add` / `update` / `delete` 三类操作；
3. `edit_file` 保留不动（短文本、单点替换仍更省）；
4. 快照测试补 `@@` 命中 / 上下文不符 / 多文件批处理 / 半途失败整批回滚 四类用例。

**验收**：`tests/patch.test.mjs` 新增用例全绿；快照新增 `apply_patch` 四例；门禁九步通过；`tool-search` 中文"打补丁/按上下文改"能命中。

**落地结果（2026-11-16）**：

- `patch.ts` 新增 `parsePatch()` 与 `applyContextHunks()`：`@@` 锚点只用来收敛候选位置，匹配本身逐行严格相等，不做模糊匹配；
- 新工具 `apply_patch`（`chat-tools.ts` 的 `APPLY_PATCH_SCHEMA`，`caps.fsEnabled` 时注册），支持一次 `Update File` / `Add File` / `Delete File`；
- 执行器 `execApplyPatch`（`chat-agent.ts`）：**先把所有文件算完再落盘**，只要一处锚不上就整批不动；删除仍守"本轮先 read_file 过才允许删"；写完自动 tsc 检查 + Post hook；
- `tool-search` 同义词补 `打补丁 / 上下文补丁 / 锚点 / 按行改` → `apply_patch`；
- 测试新增 7 条（解析 / 落地 / 上下文不符整批不落 / 多命中靠锚点收敛 / 多文件 / 格式错误带行号 / 工具面接线），`tests/brain-patch-and-truncation.test.mjs` 19 条全绿；基线 `requirements-coverage.csv` 相应 +7 行；
- 本地九步全量门禁 233.9s 通过。

**已知边界（没做）**：① ~~`*** Move to:` 暂不支持~~ → **第 7 批已补**（2026-11-16：改名 + 改内容一次做完，目标被占用即拒，先落新文件再删旧文件）；上下文也已补到三级（逐字符 / 忽略行尾 / 忽略首尾）；② 执行器的"全算后落盘"已有真跑用例（move 路径），但"写盘中途失败不回滚"仍只有源码断言；③ 写盘失败不回滚已写成功的文件（避免二次破坏），只如实回报；④ 未做 Codex `seek_sequence` 的第四级"标点归一化模糊匹配"（避免把错误内容按标点差异硬落）。

### 2. hooks 事件面 — ✅ 已攻克（2026-11-16）

**Codex**：`hooks` 是独立 crate，`events/` 下 12 个文件，事件全集为 `session_start` / `session_end` / `user_prompt_submit` / `pre_tool_use` / `post_tool_use` / `permission_request` / `model_request` / `compact` / `interrupt` / `stop`；带 discovery（从配置发现规则）与 command runner（跑外部脚本）。

**小逻原来**：`hooks.toml` 已在用，但只有 PreToolUse 拦截与 Post 验收两个点；规则解析埋在 `chat-agent.ts` 的私有方法 `parseHooksToml` 里，不可测、也不方便加事件。

**改法**：取 Codex 事件面里最值钱、又不需要宿主配合的四个（`session_start` / `session_end` / `user_prompt_submit` / `permission_request`），规则可声明 `command` 走既有命令通道与四档审批。

**落地结果（2026-11-16）**：

- 新建 `lib/brain/hooks.ts`：`HookEvent` / `HookRule` 类型 + `parseHooks()` / `normalizeEvent()` / `hookMatches()` / `fillCommand()`；解析器仍是零依赖子集（`[[hook]]` + `key = "value"`），坏行跳过；
- **未知事件名整条丢弃**，不静默降级成 `pre`（否则一个拼错的观测钩子会变成拦截器，工具全被挡）；
- `chat-agent.ts` 增加 `runEventHooks(event, payload)`：只有声明了 `command` 的规则才真跑，走 `ports.command.run`（命令闸门与四档审批照旧），单条 60 秒、与 Post 验收共享本轮 6 次额度；
- 事件接线：`session_start` 只在会话首轮（`turnId === 1`）跑一次；`user_prompt_submit` 每轮跑，输出以 `[钩子]` system 消息注入模型上下文；`session_end` 在轮末 `memoryPipeline` 之后跑；`permission_request` 插在 `execRunCommand` 解析完参数、三支分派之前，**命令退出码非 0 即拒绝执行**（`trackFailure` 回流，禁止换写法绕道）；
- 模板变量：`{command}` / `{prompt}` / `{tool}` / `{path}` / `{reason}`；没传的占位符原样保留，便于一眼看出命令写错；
- 测试新增 7 条（解析含未知事件丢弃 / 事件名归一 / 三重门匹配与坏正则 / 模板替换 / 接线断言 + 旧解析器已删 / **真跑：轮首两事件执行 + `permission_request` 非 0 拦下命令且模型收到拒绝回流** / **真跑：钩子失败只提醒不阻断，未命中的命令照常执行**），`tests/brain-hooks-events.test.mjs` 全绿（真跑那两条用 `createChatAgent` + 桩端口，不是源码正则）；基线 `requirements-coverage.csv` 相应增行。

**已知边界（没做）**：

1. `session_end` 的粒度是「一轮」而不是 Codex 的「进程会话」——小逻的宿主没有显式会话结束信号，这里取"本轮答复交付完"作为会话边界，源码注释已写明差异；
2. ~~没接 `model_request` / `compact` / `interrupt` / `stop` 四个事件~~ → **第 7 批已补**（2026-11-16）：`model_request` 每轮第一次请求前跑一次（只观测/注入提醒，不做硬闸）；`compact` 在压缩前留痕；`interrupt` 在两个中止返回路径触发；`stop` 在交付后触发。仍存的粒度差：`model_request` 是一轮一次而不是每次请求一次，`compact` 拿不到压缩前后的 token 差值；
3. 事件型钩子只记录不回溯：`session_end` 跑完不改已交付的答复，仅留痕；
4. `permission_request` 只挂 `run_command` 一个入口（`write_file` / `apply_patch` 的写入仍由既有只读目录锁和删除双锁管），没有做成所有工具的通用审批前置。

### 3. 终端 PTY — ✅ 已攻克（2026-11-16，含降级边界）

**Codex**：`utils/pty` crate，跨平台伪终端，逐行回显 + 交互输入。

**小逻原来**：`list_sessions` 只能看退出码/TTL/保尾输出，交互会话是 `spawn` + 三根管道（isatty=false），REPL / ssh / npm 这类看 isatty 的程序行为不对。

**落地结果（2026-11-16）**：

- 新建 `app/lib/pty-adapter.ts`：`probePty()`（探测可用性与后端 conpty/openpty）+ `openPty()`（惰性加载 node-pty，`spawn` 后接 write/onData/onExit/kill/end）；`loadNodePty()` 用字符串形式的动态 import，避免打包器把它当硬依赖、也避免 CI 因为没有原生编译工具链而挂；
- `types.ts`：`CommandPort.startSession` 增加 `pty?: boolean`；`StdinSessionResult` 增加 `pty?` / `ptyNotice?`；
- `brain-sandbox.ts`：`startBrainStdinSession` 在 `opts.pty` 时先试真 PTY（成功则记录 `ptyMode: true`，输出走 `onData`）；失败/模块缺失则退回原管道实现，并把 `probePty().reason` 作为 `ptyNotice` 回流；写输入、close、TTL 回收、进程退出清场四条路径都按 `ptyMode` 分叉（PTY 写原始行、收尾先发 EOF 字节再 kill）；
- `brain-command-gate.ts` / `server-ports.ts`：`pty` 一路透传，审批仍在 `withApproval` 闸门里；
- 工具面：`run_command` 增 `pty` 参数（仅 `interactive=true` 有效），`chat-agent` 把结果写成 `【真终端】isatty=true` 或 `【真终端不可用，已降级】<原因>` 让模型知道自己在哪种会话里；
- 测试 4 条：本机无 node-pty 时 probe 如实报不可用 / 模块缺失返回 null / 假模块下 spawn 参数与读写退出回调全接通（含 EOF 字节与 kill）/ 接线断言（类型、schema、agent 透传、sandbox 降级、闸门透传），`tests/brain-pty.test.mjs` 全绿。

**已知边界（没做 / 没验）**：

1. **真 ConPTY / openpty 没有真机端到端验证**：本机与 CI 都没装 `node-pty`（原生模块不进依赖），所以真 PTY 分支只有"假模块"单测覆盖；真正跑 `npm init`、`ssh`、`node` REPL 三个场景需要先在宿主 `npm i node-pty` 再人工验；
2. 没有自动安装 node-pty：是否把它做成可选安装包（如 `npm i node-pty` 写进 README / 安装脚本）需要老板定，因为会引入原生编译依赖；
3. 没有做终端尺寸协商（cols/rows 固定 120x30）与 ANSI 颜色归一：输出按 utf8 原样回流，带颜色的 CLI 会给模型一串转义码；
4. 未接真 PTY 的窗口 resize（`terminal_resize`），交互里按列宽换行的 TUI 仍可能错行。

### 4. 子 Agent 可写 / 并行 — ✅ 已攻克（2026-11-16，并行限只读）

**Codex**：`spawn_agent` 可指定写权限、可并行派多个。

**小逻原来**：`dispatch_subagent` 只读、单任务、12 步 / 6 分钟、结论回填；子 Agent 的 `writeFile` 直接抛"只读"。

**落地结果（2026-11-16）**：

- 工具面（`chat-tools.ts`）：`dispatch_subagent` 增 `tasks`（2–3 个互不依赖的只读任务，并行跑、结论合并）与 `canWrite`（默认 false）；`required` 去掉，`task` / `tasks` 二选一；
- 执行器（`chat-agent.ts`）：`execDispatchSubagent` 拆出 `runSubagentTask(task, maxSteps, canWrite)`；并行批次用 `Promise.all`，**并行只放只读**，写任务一律串行（多个子 Agent 同时落盘会互相踩，改动也无法归属）；单个任务失败/超时都转成可读文字，不把异常抛给主循环；
- 写权限：`ports.subagent.write === true` 才允许；没开时 `canWrite=true` 直接拒绝，不偷偷降级成写。可写子 Agent 的 `writeFile` 走同一个沙箱 fs 口（路径围栏照旧），且**改动登记回主线程**：写入 `turnChangedFiles`、结论里附 `【子 Agent 改过的文件】`，交付前主线程自己核对；
- 子 Agent 仍守 read-before-write（它自己的 `readPaths` 管），且不带 `command` / `subagent` 口（防递归与越权执行）；
- `server-ports.ts` 显式声明 `subagent: { maxDepth: 1, write: true }`（写权限由宿主开关决定，默认只读能力仍保留）；
- 顺手修掉一个真 bug：子 Agent 的 6 分钟超时定时器没清，跑完还要为 timer 吊着进程不退（`clearTimeout` 放 `finally`）；
- 测试 4 条（真跑）：并行 2 任务且第二个在第一个收口前就启动（真并行）/ 宿主没开写权限时拒绝且零落盘 / 开权限后子 Agent 读→写成功且改动回流 / 只读档下写请求被挡在 fs 口外面，`tests/brain-subagent-parallel.test.mjs` 全绿。

**已知边界（没做 / 没验）**：

1. **并行只支持只读任务**：`canWrite + tasks` 会退化成串行执行；Codex 里多写 Agent 并行的冲突治理（文件锁 / 冲突合并）没有做；
2. 子 Agent 深度仍是 1（子 Agent 不带 `subagent` 口），递归派发没开；
3. 子 Agent 不能跑命令（`command` 口仍不传），需要执行的环节留主线程；
4. 并行批次没有总预算闸：3 个子 Agent 各自 12 步 / 6 分钟，token 全计回父线程，极端情况一轮能烧掉父线程大半预算（只在 config 里做了单子 Agent 的 budget 上限，没有做批次求和上限）。

### 5. MCP 企业级认证 — ✅ 代码已补齐（2026-11-16，真实 IdP 未验）

**Codex**：`rmcp-client` 支持机密客户端（client_id + client_secret，basic/post 两种端点认证）、`token_exchange`（RFC 8693 / EMA）、失败重试退避。

**小逻原来**：公开客户端 + PKCE + 30 秒提前刷新 + 401 换 token 重试一次；没有 client_secret、没有机器类 grant、token 端点失败就失败。

**落地结果（2026-11-16）**：

- `mcp-oauth.mjs` 新增机密客户端：`oauth.clientSecret` + `authMethod`（`client_secret_basic` / `client_secret_post`）；basic 走 `Authorization: Basic`，post 走表单；**secret 只在内存里拼进请求，不落盘**；只配 secret 不配 client_id / secret 为空直接报错（与 Codex 的校验一致）；
- 新增 `client_credentialsToken()`：无人值守 M2M，没有 refresh_token，过期就重取；
- 新增 `exchangeToken()` + `TOKEN_EXCHANGE_GRANT`：按 RFC 8693 发 `subject_token / subject_token_type / requested_token_type / audience / resource / scope`；subject token 来源是 `oauth.subjectToken` 或环境变量 `XIAOLUO_MCP_SUBJECT_TOKEN`，缺失时回 `needs_subject_token` 并告诉你去哪配；
- `oauthConfig` 支持 `oauth.grant`（`authorization_code` / `client_credentials` / `token_exchange`）；`ensureToken` 与 `refreshRejected` 按 grant 分叉：机器类直接重取，不再假装能 refresh；
- token 端点重试背压：只重试 408/425/429/5xx 与网络失败，最多 3 次，指数退避 300ms→封顶 5s + 抖动，服务器给了 `Retry-After` 就按它等；4xx 配置/凭据错误立即失败；
- `mcp-runtime.mjs`：机器类 grant 的 `oauth/login` 不走浏览器，直接取一次 token；缺 subject token 的提示改成"去配环境变量/写 mcp.json"，不再指路点授权；
- 测试 5 条（真跑假授权服务器）：basic 不进表单且 token 可复用 / post 表单 + 成对校验 / token_exchange 参数齐全与缺 token 提示 / 429 重试而 400 不重试且网络抖动会重试 / 机器类 401 后重取，`tests/mcp-oauth-enterprise.test.mjs` 全绿。

**已知边界（没做 / 没验）**：

1. **没有真实企业 IdP 端到端**：Linear 只验到"发现 / 动态注册 / 授权地址"，换 token 后半段仍卡在人工登录；Okta、Azure AD、Auth0 的 client_credentials / token_exchange 一次都没跑过，所以只能说"代码具备，未验证"；
2. 没做 `jwt-bearer` grant（Codex 有 `JWT_BEARER_GRANT_TYPE`）与 mTLS / DPoP；
3. 没做 `WWW-Authenticate` 的 `error="insufficient_scope"` 自动升 scope 重授权（现在只是把 scope hint 拼进授权地址）；
4. 重试退避只做 token 端点，MCP 工具调用本身的 5xx 重试仍由调用方决定；
5. 机密客户端的 secret 目前从 mcp.json 明文读（Codex 也一样），没有接系统钥匙串。

### 6. POSIX 内核沙箱

**Codex**：`landlock`（191 处）+ seatbelt，Linux/macOS 都有内核级隔离。

**小逻现状**：Windows MIC-low 真机验过；POSIX 未开工。

**改法**：Linux 接 `landlock`（bwrap 兜底），macOS 接 `sandbox-exec` 剖面；CI 加 `ubuntu-latest` 沙箱用例。

**验收**：越界读写/网络在 Linux 上真被拦，且有测试；Windows 档不回退。

（2026-11-21 决定：本机只用 Windows，POSIX 隔离没有使用场景，**不做**。Windows 档已有 MIC-low + 路径围栏 + 四档审批 + guardian + egress proxy，安全面不因缺 POSIX 而下降。等真有 Linux/macOS 宿主再按上面做法补，不提前写空壳。）

---

## 第 7 批：六项之外的代码级差距（沙箱除外）

2026-11-16 按两边源码重扫（Codex 110 个 crate、`core/src` 144 个 `.rs`；小逻 `app/` 全量 keyword 扫描）。
判定口径：只在 Codex 有实际实现、小逻代码里 0 命中的才算"差距"。

### 已补（本轮）

| # | 能力 | 补了什么 | 证据 |
|---|---|---|---|
| 7.1 | apply_patch 语义 | ① 支持 `*** Move to: <path>`（改名 + 改内容一次做完，目标不许被占用，先落新文件再删旧文件）；② 上下文匹配由"逐行严格相等"升级到三级（逐字符 → 忽略行尾空白 → 忽略行首尾空白），与 Codex `seek_sequence` 前三级对齐；同一级命中多处仍判不唯一，绝不往更松一级猜 | `patch.ts` / `chat-agent.ts execApplyPatch`；`tests/brain-patch-and-truncation.test.mjs` 22 条（含 1 条真跑 move） |
| 7.2 | hooks 事件面 | 补齐 10 事件里的 `model_request` / `compact` / `interrupt` / `stop`：model_request 每轮第一次请求前跑一次（观测/注入提醒，不做硬闸）；compact 在压缩前留痕；interrupt 在两个中止返回路径触发；stop 在交付后触发 | `hooks.ts` / `chat-agent.ts`；`tests/brain-hooks-events.test.mjs` 8 条（含 1 条真跑断言 model_request/stop 各一次） |
| 7.3 | 出站网络代理（最小版） | 新建 `app/lib/egress-proxy.ts`：本机 HTTP 代理（只监听 127.0.0.1）、域名白名单/黑名单（黑名单优先、`*.corp.com` 后缀通配、空白名单=全拒）、CONNECT 隧道放行/拒绝、明文 HTTP 转发时按目标主机注入凭据头（token 从环境变量读，不进审计）、裁决审计（有上限）。`hooks.toml` 写 `[sandbox] egress = "proxy"` 才启用；四个命令入口（run_command / 常驻服务 / git / 交互会话）统一走 `networkEnvForUser`，`egress.allow` 与 `network_allow` 共用一份，避免两处配置打架 | `egress-proxy.ts` / `brain-sandbox.ts`；`tests/brain-egress-proxy.test.mjs` 6 条（含真跑 CONNECT 隧道 + 凭据注入） |
| 7.4 | MCP elicitation / resources / 连接池 | ① 客户端在 initialize 里声明 `elicitation` + `roots` 能力，并能应答服务器反向请求（stdio 与 streamable HTTP 两条传输都接）：`elicitation/create`（url 模式确认 / 表单模式弹窗 / 无通道默认 decline / 5 分钟超时 cancel，内容按 JSON Schema 校验必填与类型，不合格退回 decline）、`roots/list`、`ping`、未知方法 -32601；② `resources/list` + `resources/templates/list`（模板失败不影响主列表）+ `resources/read`，内核新增内置工具 `list_mcp_resources` / `read_mcp_resource`（对齐 Codex 的 `list_mcp_resources` 形状）；③ 连接池空闲 10 分钟回收（`unref` 定时器，不拖住进程） | `客户端/source/desktop/mcp-runtime.mjs`、`main.mjs`（表单窗口 + 系统对话框）、`后台/.../chat-tools.ts`、`chat-agent.ts`、`agent-ports.ts`、`types.ts`、`xiaoluo-brain-panel.tsx`；`tests/mcp-elicitation-resources.test.mjs` 6 条（假服务器真跑协议） |
| 7.5 | 线程库（列表 / 检索 / 归档） | 新建 `thread-store.ts`（事件流之上不重复存储）：① `listThreads` 只读文件尾（256KB 窗口按需放大）拿 lastSeq / 体积 / 更新时间；② `searchThreads` 跨会话扫 payload，摘要 60 字，支持按会话过滤与上限；③ `compactThreadEvents` 保留最近 N 条、前缀进 `.archive/`、临时文件 + rename 原子重写、seq 不重编；④ 接口 `GET/POST /api/v2/brain/threads`（只返回本人线程） | `thread-store.ts`、`threads/route.ts`、`event-log.ts`（导出事件根路径）；`tests/brain-thread-store.test.mjs` 5 条 |
| 7.6 | skills 隐式调用识别 | 新建 `skill-selection.ts`：解析能力清单的技能行，按老板原话打分（显式 `/name`、`@name`、原名出现 → 60–100 分；描述词元重叠按比例 ≤60 分，中文走二元组），过阈值才返回；每轮在 `reply()` 里清旧提示并按命中注入 `[技能提示]`（只引导 load_skill，不硬激活） | `skill-selection.ts`、`chat-agent.ts`、`agent-host.ts`、`agent-ports.ts`；`tests/brain-skill-selection.test.mjs` 5 条（含 1 条真跑断言注入与换话题清理） |
| 7.7 | 文件索引 / 变更监听 | 新建 `app/lib/file-index.ts`：① 工作区路径索引（跳过 node_modules/.git/dist 等，上限 2 万条，超限标 truncated）；② 模糊打分五档（basename 全等 100 > 前缀 90+ > 子串 80 > 路径子串 70 > 子序列 40），按分数→路径长度→字典序排；③ `fs.watch(recursive)` 变更即标脏（300ms 防抖、`unref` 不拖进程，监听不可用时退回 30s TTL），按工作区根复用；④ 新工具 `fuzzy_find_files`（人话查询，与正则 `find_files` 并存）+ `fs` 口 `fuzzyFind` + `fuzzy` action；桌面端同一套打分与索引缓存（`local-runtime.mjs`） | `file-index.ts`、`brain-sandbox.ts`、`fs/route.ts`、`types.ts`、`server-ports.ts`、`agent-ports.ts`、`chat-tools.ts`、`chat-agent.ts`、`xiaoluo-brain-panel.tsx`、`客户端/.../local-runtime.mjs`；`tests/brain-file-index.test.mjs` 6 条（打分分档 / 遍历跳过 / 缓存与子目录过滤 / watch 标脏 / 双端算法一致 / 工具注册与接线） |
| 7.9 | guardian 审查 | 新建 `guardian.ts`：① 规则信号（凭据文件 + 外发/编码、远端脚本管道执行、强制推送、反取证 → high 直接拒；越界批量删除、凭据编码 → medium 转复核），`--force-with-lease` 不误伤；② 可选模型第二意见（`hooks.toml [guardian] review = "model"` 才开）：带上本轮目标与本轮风险信号，只回 `allow/review/deny` + 一句理由，8 秒超时/回包坏都按 review，绝不因审查通道故障自动放行；③ `run_command` 执行前拦一道，deny 回流理由、review 挂到结果里 | `guardian.ts`、`chat-agent.ts`（`guardianCheck` + 轮首传目标）、`brain-sandbox.ts`（种子 hooks 注释）；`tests/brain-guardian.test.mjs` 7 条（配置/规则/提示词/回包解析/裁决合成/真跑拦截/接线） |
| 7.8（A 档） | code-mode 最小档：`run_code` | 新建工具 `run_code`（javascript / python / powershell / bash）：脚本写进工作区 `.xiaoluo-code/` 临时文件 → 交给 `run_command` 同一条链路（permission hooks + guardian + 沙箱 + 超时 + 审批门）→ 成功即删、失败保留路径供 `read_file`；脚本内容本身也先过 guardian（命令串只是 `node x.mjs`，危险动作在 code 里）。B 档长驻会话与 C 档 gRPC 远端按评估结论不做 | `chat-tools.ts`、`agent-ports.ts`、`chat-agent.ts`；`tests/brain-run-code.test.mjs` 5 条（注册 / 成功清理 / 失败保留 / 语言与空脚本 / 内容过 guardian） |
| 7.11 | 凭据钥匙串 | 新建 `app/lib/credential-vault.ts`：值用 AES-256-GCM 加密（随机 IV、AAD=凭据名，防"换名贴密文"）、主密钥取 `XIAOLUO_VAULT_KEY` 否则生成本地 `vault.key`（0600）、临时文件 + rename 原子写（0600）、列表只回名字/时间/备注（preview 恒为 `••••`）、解密失败抛错不当空值；接口 `GET/POST /api/v2/brain/vault`（按用户分库）；出站代理注入 token 时**先取钥匙串、再退环境变量**（启动时预取，审计不含明文）。**收尾补充**：客户端 `desktop/secret-vault.mjs`（同款 AES-GCM，数据目录内 `mcp-secrets.key/json`，0600）+ `mcp.json` 支持 `vault://名字` 引用 + 一键迁移把 env/oauth 明文搬进钥匙串 + 设置面板「MCP 凭据」读写/迁移 | `credential-vault.ts`、`vault/route.ts`、`brain-sandbox.ts`（`brainVaultDir` + 解析器）、`egress-proxy.ts`（`resolveSecret` 与预取）；`客户端/desktop/secret-vault.mjs`、`mcp-runtime.mjs`（`secrets/*` 动作与引用解析）、`agent-config-panel.tsx`（MCP 凭据面板）；`tests/brain-credential-vault.test.mjs` 6 条 + `tests/brain-mcp-secrets-vault.test.mjs` 4 条 |
| 7.12 | 可观测性（本地 trace） | 新建 `trace.ts`：每轮一个 traceId，`llm.call` 与 `tool.<name>` 各一 span；只记元信息（模型、消息条数、工具数、token、参数体积、耗时、状态），**绝不记消息正文/命令/输出**；默认关闭，设 `XIAOLUO_TRACE_DIR` 才落 `trace-YYYY-MM-DD.jsonl`（>8MB 轮转），写失败只计数不拖垮对话 | `trace.ts`、`chat-agent.ts`（`traceId` + 工具 span）、`agent-host.ts`（包 `llm.call`）；`tests/brain-trace.test.mjs` 4 条（默认关/落盘与截断/真跑同 traceId/接线） |

**7.3 已知边界**：① 没有 MITM 与证书体系，HTTPS 走 CONNECT 隧道，代理看不到明文、也不能给 HTTPS 注入凭据头（只对明文 HTTP 生效）；② 没有按进程归属统计、没有 HTTP/2 专用处理、没有 AWS SigV4 签名；③ 仍是"代理约定级"约束，raw socket / `curl --noproxy` 可绕过，进程级禁网要等内核隔离档；④ 默认关闭（不写 `egress = "proxy"` 行为与原来完全一致），因此没有做灰度开关。

**7.4 已知边界**：① 没有实现 GET SSE 长连接，服务器主动推送的请求只有随 POST 响应一起回来时才接得住；② 资源订阅（resources/subscribe）与变更通知未做；③ `resources/templates/list` 只列举不展开，模板资源读取需模型显式给 server + uri；④ elicitation 表单只支持一层扁平字段（string / number / integer / boolean / enum），嵌套对象和数组要等表单引擎；⑤ 未在真实企业 MCP 服务器上跑过（假服务器覆盖协议层）。

**7.5 已知边界**：① 检索是逐文件全文扫描，没有倒排索引（会话多、文件大的机器上会变慢）；② 归档是搬移不是压缩，`.archive/` 会持续增长，没有自动清理策略；③ 没有 Codex `reference_index` 那种"消息 ↔ 文件引用"索引；④ 列表的 eventCount 是尾部窗口计数，不是精确总量（精确值要全量读）。

**第 7 批收尾评估（7.13 / 7.14）**

- **7.13 语音 / 实时会话**：Codex 侧是 `voice-host` + `realtime-webrtc`，属于**交互形态**（麦克风采集、ASR/TTS、WebRTC 传输），不是 Agent 内核的代码能力。小逻已有桌面宿主与面板，语音入口应做在宿主层；内核这边没有可"追平"的接口缺口。结论：**本轮不做**，需要时按宿主插件补（先 ASR，再 TTS，实时会话最后）。
- **7.14 云端任务**：Codex 的 `cloud-tasks` / `cloud-client` / `aws-auth` 是商业云执行形态；小逻已有 SSH 远程工作区，能覆盖"在别的机器上跑"的核心诉求。再建一套云任务队列属于产品扩张，不是能力差距。结论：**本轮不做**，保留 SSH 远程为等价路径。

至此第 7 批 7.3–7.12 全部落地；7.13/7.14 按形态差异明确不追（与 7.8 的 B/C 档同一处理方式）。

**第 7 批后续修复（截图链路）**
- 问题：截图执行成功，但模型被告知"无视觉能力"，图片没进上下文；切换模型又撞上"智能创作暂不支持该类型模型连接"。
- 根因：① 视觉判定只看模型名启发式，登记处已有 `inputConstraints.maxByType.image` 时没采信，名字不匹配就误判成无视觉；② 对话模型下拉框只按 `modalities.includes("text")` 过滤，把图片/视频生成连接也放了进来，选中后网关按端点类型直接 400。
- 修复：`app/lib/model-vision.ts` 统一判定（image 上限 >0 优先为真、=0 优先为假，再看 modalities/名字）；`isChatEndpointKind()` 让下拉只留 chat/completions 与 messages；网关错误文案改成"这个模型连接不是对话模型（端点类型：X）"并给出下一步；截图无视觉时的工具回报带上当前模型名与选型指引。
- **复修（2026-11-17，凌晨 02:57 事故复盘）**：上面「=0 优先为假」这条本身是错的。text 连接的素材表出厂默认就是全零（`model-input-constraints.ts:80`），Provider 模板照抄这份（`settings-center.tsx:1009-1014`），登记处序列化还会把没填过的行补成同一份全零（`registry-serialization.ts:188-192`）——于是**每个**对话连接送到判定手里都是 image=0，全被判成无视觉，截图永远降级。改法：全零且无任何正数上限的表视为「没填过」= 无信息，回落 modalities/名字；表里有过任何正数才算填过，此时 image=0 仍是明确否定。拒绝文案补逃生口（设置 → 模型连接 → 输入素材能力 → 图片上限 ≥1）。图片线格式本身两条协议都通（`llm-wire.ts:71-78` OpenAI image_url、`anthropic-adapter.ts:74-77` base64 块），断的只有判定这一环。测试 `tests/brain-vision-routing.test.mjs` 6 条（含真跑：出厂全零表 + 视觉模型名 → 图片真挂进下一条请求）。

**7.10 已知边界（A 档）**：① 只有角色与协作板，没有 Codex 那样的 agent-graph 持久化、跨进程 agent 身份、消息板订阅/寻址；② 角色只改提示词与默认写权限，不是硬权限边界（真正的权限仍由宿主 `subagent.write` 与 guardian/审批把关）；③ 子 Agent 深度仍为 1（子 Agent 不再带 `dispatch_subagent`）；④ 协作板只活在当前对话实例内，进程重启即丢；⑤ 没有角色间投票/辩论（小逻原有 debate 是独立能力，两者未打通）。

**7.12 已知边界**：① 不是 OTel 协议，没有 OTLP 导出、没有 trace 后端/UI，只能读本地 JSONL；② 默认关闭，开了才有开销（每 span 一次 append）；③ 只覆盖模型调用与工具调用，子 Agent 内部（走同一端口所以也会记）与 HTTP 请求层没有 span；④ 没有采样策略，长跑会持续写盘（按天分文件、超 8MB 轮转一份 `.1`，不自动清理旧文件）；⑤ trace 文件里虽然没有正文，但工具名与参数体积仍能推断部分行为，分享前要脱敏。

**7.11 已知边界**：① 这是"文件级加密"不是操作系统钥匙串（Windows DPAPI / macOS Keychain / Linux Secret Service 未接），同机同用户拿得到 key 文件就能解；② MCP 明文迁移是**手动一键**（面板按钮 / `secrets/migrate`），插件 `plugin.json` 里声明的 mcpServers 不扫，需要写 `vault://` 引用；③ 面板只能管 MCP 本机钥匙串，服务端 `XIAOLUO_VAULT_KEY` 那套凭据仍只能调接口；④ 主密钥换了或换机器后旧密文解不开，需要重录；⑤ 没有审计日志（谁在何时读过哪条凭据没有记录）。

**7.8（A 档）已知边界**：① 每次 `run_code` 都是一次性进程，变量/句柄不跨调用，多步实验还是要写文件再 `run_command`；② 没有流式输出，长脚本只能等结束或超时；③ 脚本语言靠系统 PATH 里的解释器（`node`/`python`/`powershell`/`bash`），缺哪个就报错；④ `.xiaoluo-code/` 失败脚本不会自动清理，攒多了要手动 `delete_file`；⑤ B/C 档（长驻会话、gRPC 远端）未做，评估结论见下一节。

**7.9 已知边界**：① 规则只覆盖"凭据外发 / 管道执行 / 强推 / 反取证 / 越界批删"几类组合，不等于全量恶意命令识别；② 模型复核是同步串在命令前的，会给每次 `run_command` 加一次模型往返（默认 rules 档不付这个成本）；③ 本轮目标取自 goal 模式，普通对话下目标为空，模型只能按"命令自身风险"判；④ deny 只拦 `run_command`，服务启动 / 交互会话同样走这条前闸，但 `git` 专用口与 MCP 外部工具还没有过 guardian；⑤ 审查模型不可用时退 `review`（不阻断、不自动放行高危），仍依赖宿主审批门兜底。

**7.7 已知边界**：① 索引是一次性目录遍历，没有倒排/向量索引，超大仓库（>2 万文件）会截断且只覆盖前 2 万条（不保证命中后写入的文件）；② 模糊只按路径字面打分，不理解语义（"上周那个补丁文件"这类要靠模型换关键词）；③ 不做文件内容预索引，内容检索仍走 `grep_files`；④ 桌面端索引仅覆盖工作区内相对路径，工作区外目录请用 `find_files` 正则。

**7.6 已知边界**：① 只做"提示级"识别，不做自动激活/自动 load（避免误触发把无关技能塞进上下文）；② 中文按二元组匹配，同义词（周报/报告）不互相扩展；③ 技能描述特别长时只截前 12 个词元参与打分；④ 未支持 Codex 的 frontmatter `invocation` 显式声明字段。

### 未补（按价值排序，仍待做）

| # | 能力 | Codex 代码证据 | 小逻现状 | 价值 |
|---|---|---|---|---|
| 7.10 | 多 Agent 组织（角色/身份/图/消息板） | `agent-roles` / `agent-identity` / `agent-graph-store` / `message-board` / `runtime-agent-instance` | `debate.ts`(4KB) / `collab.ts`(2KB) 只是对话协作 | 架构级 |
| 7.10 | 多 Agent 组织（A 档） | 新建 `agent-organization.ts`：四个角色（协调者/研究员/实现者/审查者，各带系统提示词与默认写权限）、按任务措辞推断角色、`dispatch_subagent` 新增 `role` 参数、协作板记录"谁领了什么/回了什么"并随工具结果回流；**不做**角色投票、跨进程身份、持久化图数据库 | `agent-organization.ts`、`chat-agent.ts`（角色 + 协作板）、`chat-tools.ts`（role 枚举）；`tests/brain-agent-org.test.mjs` 4 条（角色解析/协作板边界/真跑带角色/接线） |
| 7.13 | 语音 / 实时会话 | `voice-host` / `realtime-webrtc` | 无 | 产品形态 |
| 7.14 | 云端任务 | `cloud-tasks` / `cloud-client` / `aws-auth` | 无（远程只有 SSH 工作区） | 形态差异，可判不追 |

### 7.8 code-mode 评估结论（2026-11-17，先评估不写空壳）

Codex 的 `code-mode` 是"把一段代码在一个长驻受控会话里执行，工具调用变成会话内 RPC"，三件事捆在一起：执行环境（本地/远端 gRPC 会话）、状态保持（变量、句柄、流）、工具代理（会话内再调工具）。小逻现在的 `code.ts` 只做"代码作为文件集交付"，执行侧靠 `run_command` 一条条跑。

拆成三档，建议只做第一档：

| 档 | 内容 | 成本 | 建议 |
|---|---|---|---|
| A 最小 | `run_code` 工具：把一段脚本写进工作区临时文件，经现有命令审批门 + 沙箱跑一次，回收 stdout/stderr/exit code，用完即删 | 2–3 天 | **建议做**：把"改完就跑"从多轮命令合成一次，风险面与 `run_command` 同级（同一审批门） |
| B 会话级 | 长驻 node/python 会话，保持变量与工作目录，支持多次 eval | 1–2 周 | 暂不做：进程生命周期、崩溃恢复、资源回收都要重做一遍；收益主要是省几轮往返，A 档已覆盖大半 |
| C 完整 | gRPC/远端会话 + 会话内工具代理 + 流式输出 | 1–2 月 | 不做：属于另一个产品形态（Codex 云端沙箱），与小逻"本地优先 + 审批门"的路线冲突 |

结论：7.8 按 A 档落地（2026-11-17 已实现 `run_code`），B/C 档不做；先有 7.9 guardian（已落地）再开放代码执行，避免"能跑任意脚本但没有审查"的洞。

---

## 架构层对比（2026-11-17，P7 内核进服务进程之后重扫）

前七批比的是「单点能力」。这一节比的是**骨架**：协议、持久化、沙箱、审批、工具面。
判定依据仍是两边源码：Codex `codex-rs`（commit `69231e1`），小逻 `后台/source/app`。

### 协议：同构，小逻是 Codex v2 的子集加自己的扩展

| 维度 | Codex（`app-server-protocol/src/protocol/common.rs`） | 小逻（`agent-wire.ts:33-58`） | 判定 |
|---|---|---|---|
| 线程生命周期 | `thread/start` `:575` / `resume` `:581` / `fork` `:587` / `read` / `list` / `search` / `archive` / `revert` | `thread/start` / `resume` / `fork` / `read`；list/search 在 `thread-store.ts`（7.5）但**没暴露成 RPC** | 形状同构；小逻缺 revert 与 RPC 化的列表 |
| 回合 | `turn/start` `:1113` / `steer` / `interrupt` `:1132` / `settings/update` | `turn/start` / `steer` / `answer` / `interrupt` | 同构；小逻多一个 `turn/answer`（反问卡），Codex 走 elicitation |
| 审批 | 请求式：`item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval`，另有 `autoApprovalReview`（模型复核） | 事件式：`event/approval` + `approval/decide`；模型复核在 `guardian.ts`（7.9） | 同构不同形；guardian ≈ autoApprovalReview，已对齐 |
| 宿主反向工具 | `item/tool/call` `:1930`（server→client 请求，dynamic tools） | `event/tool-request` + `tool/decide`（P6） | **同构**：小逻的反向代跑通道就是 Codex dynamic tools 的形状 |
| 事件流 | `item/started` / `item/completed` / `turn/completed` / `thread/compacted` / `fs/changed` …（stdio 单连接） | `event/ui` / `event/stream` / `event/turn` / `event/approval` / `event/tool-request` / `event/error`（HTTP+SSE，带重放缓冲与 `since` 水位） | 小逻多「断线补发」；Codex 断了靠客户端重连 + resume |
| 能力面 | 无 prose 能力段；工具面由 config/sandbox/feature 推（`core/src/tools/hosted_spec.rs`） | `thread/capabilities` RPC + `[运行时能力]` 段，与注册同源（`agent-ports.ts:315/343`） | **小逻独有**，见下 |
| 生态面 | `skills/list` `hooks/list` `plugin/*` `marketplace/*` `fs/watch` `thread/items/list` `thread/turns/list` `thread/goal/*` `thread/queue/*` `project/*` `memory/status|reset` `thread/realtime/*` | 技能/钩子/插件/文件索引/记忆都有实现，但停在工具与 UI 层，**没进 RPC 面** | 真差距：第二宿主拿不到这些能力 |

### 持久化与恢复：这是今天两个 bug 的共同根因

- **Codex**：单一事实源。`rollout/src/` 下 `recorder.rs`（append-only JSONL）+ `policy.rs`（记什么）+ `state_db.rs`（SQLite 索引）+ `rollout_reference_index.rs`（消息↔文件引用）+ `writer_lock.rs`（单写者）+ `reverse_jsonl_scanner.rs` / `seekable_reader.rs`（尾读/定位）。`thread/resume` 从 rollout 文件重建历史，**不存在跨进程水位**：文件就是序，重开就是重读。
- **小逻**：三处事实源。① `event-log.ts` 事件流；② 服务端存档 `.data/brain-chat/*.json`（messages + uiMessages + lastSeq）；③ 浏览器 localStorage 的 uiMessages 镜像。内核 `seq` 只在线程一生里递增（`agent-server.ts:134`），存档里的 `lastSeq` 却跨进程活着。
- **代价（2026-11-16 夜实测，均已修）**：
  1. **seq 纪元 deafness**：服务重启/回收后内核 seq 从 1 重来，面板拿旧水位过滤，每条事件被当重复丢掉 → 回合照跑、界面一条不出。修：句柄交回 `seq`（`agent-server.ts:752/769/788/801/848`），宿主读数回退即重定（`use-chat-agent.ts:388`、`agent-client.ts:179 rebaseSeq`）。
  2. **冻结能力面**：`[运行时能力]` 段原来「历史里没有才注入」，一旦落进存档就永不刷新 → 闸门开关、换宿主、代码升级改了口径，小逻仍照旧清单点菜（他 00:42 那轮拒绝用只读 `desktop_inspect` 就是读到了升级前的旧段）。修：每轮清旧重注（`chat-agent.ts:414`），与 `[技能提示]`/`[当前目标]` 同一治理方式。
- **结论**：症状修了，结构没修。只要 uiMessages 还是第二份独立消息流，这类「两边对不上」的 bug 就还会换形状再来。见 8.1。

### 沙箱与审批：Windows already 对齐，POSIX 仍是真差距

- Codex：`core/src/sandboxing/`（landlock / seatbelt）+ `core/src/windows_sandbox.rs:72,113`（`RestrictedToken` / `unelevated` 分级）+ `windows_sandbox_read_grants.rs`（读授权白名单）。
- 小逻：Windows MIC-low（真机验过）+ 路径围栏 + 四档审批 + `guardian.ts` + `egress-proxy.ts`（7.3）。**Windows 档不输 Codex**；POSIX 内核级隔离 0 命中（原 #6，维持「没有真机验等于没做」）。
- 审批语义两边都是「策略档位 + 逐次请求 + 模型复核可选」；小逻的 `permission_request` 钩子（第 2 批）是 Codex 没有的前置可编程点。

### 仍待做（架构层，按价值排序）

| # | 差距 | Codex 证据 | 小逻现状 | 建议 |
|---|---|---|---|---|
| 8.1 | 单一事实源持久化 | `rollout/src/{recorder,state_db,rollout_reference_index,writer_lock}.rs` | **已落地（2026-11-21）**：消息与 UI 都进事件流；GET 一律按事件流重建；快照只留内核镜像与 Agent 断点账；localStorage 只在服务端写入失败时兜底 | 已闭合 |
| 8.2 | POSIX 内核沙箱 | `core/src/sandboxing/` | 0 命中 | 原 #6，2026-11-21 决定**不做**：只用 Windows，无使用场景 |

**8.1 落地说明（2026-11-21）**

- `event-log.ts` 新增 `ui_replace` / `ui_upsert`：首条 UI 事件整份播种，之后按消息 `id` 只记新增/变更/删除的条目；无 `id` 或列表变短时退回整份覆盖，不做猜测。
- `rebuildThread` 同时重建 `messages`、`usedTokens`、`interrupted`、`uiMessages`，并给 `uiEventCount`；`GET /api/v2/chat/{cid}` 一律以事件流重建消息与 UI，快照只补 `goal`、`pendingAsk`、断点账等 Agent 侧字段。
- `PUT` 先追加事件再写快照；一旦 UI 进入事件流，快照就只写内核镜像（`uiMessages: undefined`），不再复制第二份消息流。旧线程首次保存自动补 `ui_replace` 完成迁移。
- `HttpChatStore.save` 改成“先上报服务端，失败才落 localStorage”，localStorage 从第二事实源降为断网兜底缓存。
- `compactThreadEvents` 在裁剪边界合成一条 `ui_replace`，UI 投影不会因为旧 `ui_replace` 被归档而丢卡片。
- 测试：`thread-event-log.test.mjs` 7/7（播种/增量/改卡/换卡/无 id/列表变短/接线）、`brain-thread-store.test.mjs` 6/6（含裁剪后 UI 仍完整）；真机探针 PUT+GET 返回 `uiFromEvents: true`，快照文件确认 `hasUi: false`；`tsc --noEmit`、构建通过；PID 34492。

**8.3 落地说明（2026-11-21）**

- `turn` 事件：每次宿主回合号前进时，PUT 在消息/UI 事件前写入 `turnId / messageStart / uiStart`，给回滚提供边界；旧线程没有这层事件，必须先发一条新消息完成迁移。
- `turn-revert.ts`：纯函数 `planTurnRevert(events, toTurnId)`，按边界截断消息、按 `turnId` 过滤 UI；越界/无边界/非法回合号/边界后发生过压缩都明确拒绝，不猜。
- `POST /api/v2/chat/{cid}/revert`：追加 `messages_replace` + `ui_replace` + `meta`（不物理删历史，审计保留），并同步截断快照的 `messages`、`lastTurnId`，下一次 PUT 的边界才不会把回滚掉的消息算回来。
- `thread/revert` RPC：拒绝在跑回合；丢掉注册表里的旧线程，用截断快照重建；`AgentClient.threadRevert` 与 `useChatAgent.revertToTurn` 接上，成功后本地消息流、`lastTurnId`、事件水位一起回退。
- UI：有回合边界（`revertReady`）且不在忙态时，用户消息旁出现「回滚到此前」，确认后执行；旧线程/压缩过的历史不显示入口或明确报错。
- 真机验证：探针 3 轮（6 消息/6 UI）回滚到第 2 轮之前，GET 变 2 消息/2 UI、`lastTurnId=1`，事件流末尾是 `messages_replace → ui_replace → meta`；快照 `lastTurnId=1`、无 UI 副本；`thread/revert` RPC 两次调用分别返回 `existed:false` / `existed:true`，均 200。
- 测试：`turn-revert.test.mjs` 5/5；存档相关合计 21/21；`tsc --noEmit`、构建通过；PID 21596；备份 `dist.prev-turnrevert-20261121`。

**8.4 落地说明（2026-11-21，宿主侧队列）**

- 忙时发送不再撞回合：新任务进 `queuedTurns`，当前回合结束后自动派发队首；输入条按序展示「排队中」，可立即插话、编辑、移除。
- 队列持久化：`localStorage` key 为 `xiaoluo-brain-queue:<taskId||canvasId>`，刷新/切页签不丢；坏数据直接丢弃，附件过大写失败时内存队列仍可用。
- 顺序控制：`moveQueuedItem` 纯函数做相邻交换，队首上移、队尾下移原样返回；输入条加「提前一位 / 推后一位」，首项禁用上移、末项禁用下移。
- 测试：`turn-queue.test.mjs` 3/3（交换、越界不动、宿主接线）；8.1/8.3/8.4 合计 21/21；`tsc --noEmit`、构建通过；PID 29440；备份 `dist.prev-queue-20261121`。
- 边界：目前是宿主 UI 队列，尚未进 `agent-wire` 的 `thread/queue/*` RPC 面；语义等价于 Codex 的排队执行，第二宿主还看不到这层队列。

**8.6 落地说明（2026-11-21，生态能力 RPC）**

- 新增 8 个方法，全部以 `conversationId` 为作用域：`skills/list`、`hooks/list`、`plugins/list`、`fs/watch`、`thread/items/list`、`thread/goal/get|set|clear`。
- `skills/list` 用宿主在 `thread/start` 报上来的能力清单，经同一份 `parseSkillCatalog` 还原，不另建第二份技能表。
- `hooks/list` 读工作区 `hooks.toml`，与回合内钩子共用缓存与解析器；坏文件仍按空表处理。
- `plugins/list` 扫 `plugins/<name>/plugin.json`，带回版本、描述与 `skillCount`，没有 fs 口返回空表。
- `fs/watch` 按内容摘要比，不依赖 mtime；返回 `added / changed / removed` 三态和本轮 `digests`，宿主可用 `since` 只报增量。
- `thread/items/list` 只返回 user/assistant 可见条目，系统提示词与内部提示不外泄；`thread/goal/*` 读写当前目标，set/clear 同时写 journal 与状态事件。
- 测试：`brain-ecosystem-rpc.test.mjs` 4/4（技能解析、插件空表、钩子/条目/goal、fs/watch 参数纪律与增改删三态）；协议、钩子、技能选择等相关回归合计 62/62；`tsc --noEmit`、构建通过。
- 真机验证：浏览器内直接 POST `/api/v2/brain/agent` 探针 `brain-eco-probe-20261121`，`skills/list` 返回 `probe-skill`，`hooks/list` / `plugins/list` / `thread/items/list` / `fs/watch` 均返回空表，`thread/goal/set → get` 一致、`clear` 后为 `null`；全部 200。PID 49700；备份 `dist.prev-ecorpc-20261121`。

**8.5 落地说明（2026-11-21，多 Agent 图/身份/消息板）**

- `AgentBoard` 从“只记节点与消息”升级成可持久化的协作图：根身份 `root`（协调者），每个子 Agent 有稳定身份 `id / role / label / parentId / createdAt`，并生成 `root → 子节点` 的委派边。
- 新增 `agent/graph` 与 `agent/messages` RPC：第二宿主拿得到根身份、子身份、节点、边和最近消息板；消息只给分工与结果摘要，不泄子 Agent 全文。
- 图随线程快照走：`ChatAgent.serialize()` 增加 `agentGraph`，`resumeFrom()` 恢复身份、边、节点和消息；`ChatPersistence` / `AgentThreadSnapshot` / `thread/read` / `thread/start` / `thread/revert` 全链路透传，刷新后分工不丢。
- 续号防撞：恢复时把全局节点序号抬到已有身份的最大值，新派发的子 Agent 不会复用旧 id。
- 测试：`brain-agent-org.test.mjs` 6/6（角色、消息板上限、身份/边、restore 续号、serialize/resume、真实 dispatch）；`brain-ecosystem-rpc.test.mjs` 5/5（含图随快照恢复）；协议、存档、回滚相关回归合计 74/74；`tsc --noEmit`、构建通过。
- 真机验证：浏览器 POST `/api/v2/brain/agent` 探针 `brain-graph-probe-20261121`，`thread/start` 带图存档后 `agent/graph` 返回根身份/子身份/节点/委派边/消息板，`agent/messages` 返回 2 条，`thread/read` 的 `snapshot.agentGraph` 与输入一致。PID 41852；备份 `dist.prev-agentgraph-20261121`。
| 8.3 | 回合回滚 | `ThreadRevert` / `ThreadReverted` + `thread-store/src/local/rollout_lineage` | **已落地（2026-11-21）**：`turn` 事件记回合边界；`POST /api/v2/chat/{cid}/revert` 截断消息与 UI 后追加 replace；`thread/revert` 丢掉旧线程按截断快照重建；用户消息旁出现「回滚到此前」 | 已闭合 |
| 8.4 | 回合队列 | `thread/queue/{add,list,start,reorder}` | **宿主侧已落地（2026-11-21）**：忙时入队、回合结束自动派发、持久化、上/下移重排；RPC 面未做 | 宿主可用；跨宿主再补 RPC |
| 8.5 | 多 Agent 图/身份/消息板 | `agent-graph-store` / `agent-identity` / `message-board` | **已落地（2026-11-21）**：根身份+子身份+委派边进线程快照；`agent/graph` / `agent/messages` 可读；restore 后续号不撞 | 已闭合 |
| 8.6 | 生态能力 RPC 化 | `skills/list` `hooks/list` `plugin/*` `fs/watch` `thread/items/list` `thread/goal/*` | **已落地（2026-11-21）**：8 个方法上线；技能/钩子/插件/文件变化/线程条目/goal 第二宿主都能隔着协议读；goal 可写 | 已闭合 |
| 8.7 | 语音 / 云任务 | `thread/realtime/*` / `cloud-tasks` | 无 | 形态差异，沿用 7.13/7.14 结论：不追 |

### 小逻独有 / 更强（别妄自菲薄的那一栏）

1. **能力面说真话三件套**：闸门感知声明（`host-bridge.ts:57 GATED_HOST_PORTS`，关闸收 desktop/webdriver/ssh、留只读 uia）＋注册与说明同源（`agent-ports.ts:315/343` → `chat-tools.ts:1496-1497` / `prompts.ts:144-145`）＋每轮重注（`chat-agent.ts:414`）＋`thread/capabilities` RPC。Codex 没有「宿主闸门」概念（它的隔离靠内核不靠开关），也没有 prose 能力段——这一栏是小逻因多宿主而长出来的、Codex 不需要也还没有的东西。
2. **断线补发 + 纪元重定**：SSE 重放缓冲 + `since` 水位 + `rebaseSeq`（`agent-client.ts:179/247`）。Codex stdio 单连接，没有这一层。
3. **桌面控制面**：UIA 语义枚举 / CDP 外部浏览器 / 整桌键鼠 / SSH（`agent-wire.ts:224-231`）。Codex 无桌面控制。
4. **画布与交付面**：`generateMedia` 直派节点、`setup_service` 服务搭建、预览卡/结果去向/交付卡。Codex 无。
5. **guardian 默认 rules 档**：不付模型往返就有高危拦截；Codex `autoApprovalReview` 是模型档。
6. **双端凭据钥匙串**（7.11）：Codex 的 mcp.json 仍明文（原文档已记）。

---

## 复核时发现原文档两处偏差（已改）

1. 原文写"生命周期 hooks：小逻无 Codex 式钩子"——**不准确**：小逻已有 `hooks.toml` 的 PreToolUse + Post 验收 + 技能 verify，差距是"事件面窄 + 不能跑外部命令"。
2. 原文"只剩四处差距"与总表六行不一致——已统一成六项，并把"编辑语义"从"Codex 更强"细化为"实现深度差一档（没有 `@@` 上下文 diff）"。

## 取证路径

- Codex：`C:\Users\Zh\Documents\Qoder\2026-10-20\3a669cb8\codex_probe\codex-69231e119bfca0b14453515e97d99688ce1c47c9\codex-rs`
- 小逻：`D:\projects\xiaoluo ai agent OS\后台\source\app\xiaoluo-brain\lib\brain\{patch.ts,chat-tools.ts,chat-agent.ts}`
- 取证命令示例：`rg -c apply_patch codex-rs` → 223；`rg -c landlock codex-rs` → 191；`rg -c spawn_agent codex-rs` → 27。
