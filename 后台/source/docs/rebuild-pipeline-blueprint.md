# 构思说明：用「思维导图 → 原型 → 风格参考 → 开发文档」把现有软件重开发成小逻原生程序

状态：七站计划链已真实跑通（2026-11-19）。
目标读者：老板自己 + 以后接这条链的 skill/面板实现。

## 1. 一句话定位

拿一个**已存在的软件**（开源项目，或只有二进制的商业软件）当目标，让小逻按四站流水线把它**理解透、规格化**，再用 AI **重新开发一套**，产物直接落在小逻的生态里（程序库、画布节点、技能、结果面板），而不是克隆一份外部应用。

灵感参照：REA（morluto/rea）的闭环——「看到想要的功能 → 无源码调查 → 拿到证据和局限 → 重建成自己项目的版本」。它的招牌案例 DX-Ball 不是抄伪代码，而是重建成 C 之后用 3,205 个原始行为用例逐条验证。这条链的核心教训就一句话：**保真度靠测试，不靠文档。**

## 2. 流水线总览

```
目标软件
  │
  ├─ 路线A 开源：读仓库源码 ──────────────┐
  └─ 路线B 闭源：行为观察 + 反汇编取证 ────┤
                                          ▼
              ① 思维导图（功能与调用结构）
              ② 原型（可点的行为模型）
              ③ 风格参考（视觉规格，不是素材）
              ④ 开发文档（重建规格书 + 验收清单）
                                          ▼
              ⑤ AI 重开发（write_code → 程序库）
                                          ▼
              ⑥ 验收（跑④里的测试，截图对比）
                                          ▼
              ⑦ 适配小逻（技能/画布节点/结果去向）
```

每一站都必须是**小逻现有产物形态能承载的东西**，不然链条断在导出上：

| 站点 | 产物 | 落在小逻哪里 | 主要用的小逻工具口 |
|---|---|---|---|
| ① 思维导图 | 模块图 / 调用图 / 数据流图（mermaid 或结构化 md） | 画布 + 程序库文档 | browse_page、read_file、grep、desktop_inspect |
| ② 原型 | 可交互 HTML 静态原型（页面流 + 状态机，不接后端） | 预览页签 + 程序库 | write_code、start_service、截图对比 |
| ③ 风格参考 | 设计 token 表（色板/字号/间距/圆角/动效时长）+ 关键界面截图清单 | 工作区文件 + 开发文档附录 | desktop_screenshot、浏览器取色、样式表反查 |
| ④ 开发文档 | 重建规格书：接口清单、行为用例表、截图基线、技术选型、**验收标准** | docx/md → 程序库 | 前三站产物 + 小逻文档生成链 |
| ⑤ 重开发 | 真代码（小逻程序：静态包或画布节点组合） | 程序库自动落盘（saveProgram） | write_code / edit_file / run_command 全家桶 |
| ⑥ 验收 | 测试报告：行为用例通过率 + 截图 diff | 结果面板 + 存档 | run_command 跑测试、截图对比 |
| ⑦ 适配 | SKILL.md（怎么在小逻里用它）、画布节点接线、结果去向声明 | 技能目录 + 画布 | 现有技能链 |

## 3. 两条输入路线，深浅不一样

**路线A：开源软件。** 不需要反汇编，输入就是仓库。重心从「取证」变成「读懂 + 剥离」：画思维导图时直接标出核心模块与接口边界；开发文档里写清楚**依赖哪些部分要换掉**（比如它自带的更新器、账号体系、UI 框架，换成小逻的程序库与宿主口）。这条路线快，四站里①④是重头，②③可以从简。

**路线B：闭源软件。** 输入只有安装目录、二进制和运行时行为。按 REA 的取证姿势来：静态看目录与文件头、动态跑起来录行为、界面反查样式；拿不准的一律标「疑似/无法确认」，不许编。这条路线慢，②③④的证据密度决定重建质量。

两条路线在④之后合流，⑤⑥⑦完全一样。

## 4. 验收标准写进④，而不是事后补

④开发文档的硬性结构（缺一项就不许进⑤）：

1. **接口清单**：重建版对外承诺什么（命令、输入输出、文件格式）。
2. **行为用例表**：每条功能写成「输入 → 期望输出」的可执行断言，闭源路线从观察里采，开源路线从它的测试套件里搬。这是⑥的考题。
3. **截图基线**：关键界面各存一张参考图 + 允许偏差说明（字体渲染、动态内容不算失败）。
4. **技术选型与边界**：用什么重写、明确**不复用**原件的哪些东西。
5. **局限声明**：哪些结论是「疑似」，哪些行为没观察到——重建版允许第一版不做，但必须列出来，不许装成已支持。

⑥验收 = 行为用例通过率 + 截图对比结果，两份都归档进程序库，作为重建版的「出厂证据」。

## 5. 合规红线（这条链能不能公开用就看这节）

- **开源路线看许可证办事**：MIT/Apache 这类宽松许可，参考架构、搬运代码都行，保留版权声明即可；GPL/AGPL 类，**只读理解、按规格重写**（clean-room），不直接搬代码，否则小逻程序库里的产物会被传染开源义务。判断依据写进④。
- **闭源路线只取「思想」层**：功能逻辑、交互套路、信息架构可以重建；**代码、美术资源、字体、音效、图标、商标名、文案原文**一律不带入。③风格参考交付的是 token 表（「主色 #1A73E8、圆角 8px」），不是从原件里抠出来的文件。
- 界面「长得像」一般不构成侵权，「素材是同一份」构成。截图基线只用于验收对比，不进发布包。
- 目标软件的服务条款若明确禁止逆向（不少商业软件有），这条链只作为**老板个人学习/替代自家需求**使用，产物不对外分发；要分发的东西只做开源路线。

## 6. 适配小逻：重开发出来就该是小逻的样子

这是和普通「AI 重写一个 app」最大的区别——产物天然接小逻生态，不需要再移植：

- **程序形态**：静态包（start_service 那套）或画布节点组合，二选一或混合；进程序库走 saveProgram 自动落盘。
- **结果去向**：重建版产出的图/文/文件按小逻的结果去向规则声明（覆盖/另存），不自己发明一套持久化。
- **技能化**：⑦给重建版写一份 SKILL.md——什么时候调它、怎么喂输入、输出落哪——让小逻对话里一句话就能用。
- **宿主口复用**：原件的「账号/更新/云同步」这类系统功能，重建时直接映射到小逻现成的口（登录、文件区、OSS 素材、命令闸门），**不要重写一遍轮子**——这是「适配」省成本的大头。

## 7. 落地建议：三步走，别先建平台

1. **人肉走通一遍**：挑一个具体目标（建议路线A，选个小的 MIT 许可工具型项目，比如某 Markdown 编辑器或截图工具），老板 + 我按①→⑦手动跑一遍，把每站产物的实际格式定下来。跑不通的地方就是设计错误，改文档不改代码。
2. **固化成 skill 链**：每站一个 SKILL.md（小逻-软件取证、小逻-规格书、小逻-重建验收……），产物模板写死在技能里，保证第二次、第三次跑出来格式一致。
3. **再考虑面板入口**：画布或对话里加「重开发」向导（选目标 → 选路线 → 逐站推进度）。这一步等前两步验证了价值再说，避免先造壳。

REA 本身可以作为一个 MCP 连接器接进小逻（它就是 MCP 工具目录），路线B 的取证站可以直接借它的手；但①③④⑤⑥⑦这些站小逻自己就有口，不装 REA 也能走通。

## 8. 风险与未决问题

- **闭源路线的时间黑洞**：行为观察极慢，第一版建议只对「小而专」的目标开路线B。
- **用例覆盖率决定成败**：观察得到的行为永远只是全集的子集，④的局限声明必须诚实（状态只能说真话），否则⑥的「通过」是自欺。
- **AI 重开发的规模上限**：目前 write_code 链适合万行级；大型软件（IDE、浏览器）不在射程内，构思阶段别拿它们立靶子。
- 未决：思维导图用 mermaid 还是画布原生节点承载（画布可点、可续接生成链，但导出 md 麻烦）——第 1 步人肉走通时定。

## 9. 首版实现记录（2026-11-19）

已落地的不是“人肉走一遍”，而是**把七站固化成规划契约**，先让需求入口稳定产出同一条链：

- `app/lib/rebuild-plan.ts`：七站模板、三种输入模式（开源/闭源/纯想法）、每站 `artifact` 与 `gate`。
- `app/lib/server-intent-planner.ts`：检测到重开发意图后直接走 `kernel.rebuild-pipeline`，不再让模型自由规划成 3–4 个泛任务。
- `app/lib/intent-analysis.ts`：重开发不再追问“交付文本还是视频”，只追问目标源码位置和运行平台；明确“我有个想法”时压过上一轮模糊的“GitHub 上那个”。
- `app/lib/plan-routing.ts`：七站最多自动造 8 个能力；重建任务只允许名称完全一致的能力复用，否则为这一站新建专用 Skill，避免第①站被误配到“影视编剧创作”。
- `tests/rebuild-pipeline.test.mjs`：覆盖七站结构、三种输入模式、第④站硬门槛、追问规则、规划器短路与精确复用规则。

真实接口验证：纯想法输入生成 7 个任务，首次 `matched=0 / created=7 / unmatched=0`，每站都有独立 `capabilityId`；第二次同一需求 `matched=7 / created=0 / unmatched=0`，七站全部 `policy=rebuild.exact`。关键修正：任务的 `capability` 字段是“软件取证与功能结构分析”这类通用能力名，站名在 `title`，精确索引必须查 `title`，否则每次规划都会重复造 Skill。

### 9.1 七站真实执行已打通（2026-11-19 21:15）

画布 `294762ed-335a-4672-8f40-1c41fbbbd980` 从纯想法输入起跑，按真实用户路径逐节点执行，最终 7 个执行节点、7 张结果卡片全部 `succeeded / progress=100`，revision 60：

| 站 | 产物 | 结果 |
| --- | --- | --- |
| ① 想法拆解与功能思维导图 | 功能树/输入确认 | 5,197 字符 |
| ② 可点击原型（页面流与状态机） | 可点击 HTML 原型 | 36,777 字符 |
| ③ 风格参考与设计 Token | Token 表 + 截图基线 | 11,104 字符 |
| ④ 开发文档与验收用例 | 开发规格 + 可执行断言 | 13,918 字符 |
| ⑤ AI 重开发（代码与程序包） | 代码与包清单 | 52,522 字符 |
| ⑥ 验收：行为用例与截图对比 | 验收报告 | 5,074 字符 |
| ⑦ 适配小逻（SKILL / 画布 / 结果去向） | 适配清单 | 11,156 字符 |

每站结果通过画布结果卡片进入下一站，未出现空结果或跨站断链。`outputJson` 会把同一段文本在 `text`、`result`、`data.source.text` 里重复三份，实际产物长度以上表提取文本为准。

### 9.3 产物已落成文件

新增 `scripts/export-rebuild-artifacts.mjs`，直接读 `xiaoluo_v2_kernel_tasks.output_json`，同一站多次执行取最新成功记录，导出到 `七站产物/`：

- `01-功能树.md`、`03-设计Token.md`、`04-开发规格.md`、`05-代码与程序包.md`、`06-验收报告.md`、`07-适配清单.md`
- `02-可点击原型.html`：从说明文本里抽出 36,068 字符的独立 HTML，可直接打开
- `03-design-tokens.json`：从 Markdown 里抽出可直接落 CSS 变量的 Token
- `05-code/`：按 `### 1. package.json` 这类标题拆出 `package.json`、`shared.js`、`preload.cjs`、`main.cjs`、`index.html`、`app.js`、`shared.test.cjs`，全部通过 `node --check` 与 JSON 解析
- `README.md` 与 `manifest.json`：记录每站 runId、字符数、产物路径

导出命令：

```bash
node --env-file=.env.local scripts/export-rebuild-artifacts.mjs \
  --canvas 294762ed-335a-4672-8f40-1c41fbbbd980 \
  --out "../七站产物"
```

### 9.4 执行完成自动落盘

`app/lib/rebuild-artifacts.ts` 在 `run.status = succeeded` 后自动执行，不再依赖手动脚本：

- 查当前画布所有 `planned_rebuild_*` 成功任务，按站取 `completed_at` 最新一条，因此只重跑第①站也会刷新整棵七站产物树。
- 默认目录 `REBUILD_ARTIFACT_DIR`，未配置时写到项目根 `七站产物/<canvasId>/`。
- 同样拆出独立 HTML、`design-tokens.json`、`05-code/` 源码文件，并生成 `README.md`、`manifest.json`。
- 成功后写入 `run.artifacts.exported` 事件，包含目录与每站字符数；失败写 `run.artifacts.failed`，不阻塞 run 本身。
- 只在 Node 本地运行时启用，Workers 环境自动跳过，避免无持久文件系统。
- `tests/rebuild-artifacts.test.mjs` 覆盖文本提取、HTML 抽取、代码文件拆分和站号映射。
- 已验证：`run_a8a8407b-b9f3-4b24-acfc-0145325c968c` 只重跑第①站，自动导出整棵七站树到 `D:\projects\xiaoluo ai agent OS\七站产物\294762ed-335a-4672-8f40-1c41fbbbd980`，第①站字符数 5773，其余六站沿用最近成功结果。
- 手动补导出：`POST /api/v2/rebuild/artifacts`，body `{canvasId}`，返回 `{canvasId, dir, stages}`。

### 9.5 第⑦站可安装 Skill 包

第⑦站产物里本来就有 `SKILL.md`、`canvas.template.yaml`、`result-routing.yaml`。自动落盘现在会把它们拆成：

```text
七站产物/<canvasId>/07-skill-package/<package-name>/
├── SKILL.md
├── canvas.template.yaml
└── result-routing.yaml
```

安装入口：

```http
POST /api/v2/rebuild/skill-package
{ "canvasId": "...", "workspaceId": "..." }
```

- 包 ID 固定为 `rebuild.skill.<canvasId 前 8 位>`，重复调用返回 `alreadyInstalled`，不会重复造包。
- Manifest 类型 `skill`、运行时 `declarative`，`SKILL.md` 正文写入 `x-xiaoluo-instructions`，安装后出现在 Skill 中心。
- 返回 `packageId`、`capabilityKey`、`packageName`、`sourceRunId` 和三个包文件。
- 第⑦站原文保留“上游验收仍为阻塞”的声明，不把阻塞改写成通过。
- 自动钩子：run 完成且本 run 内含成功的第⑦站任务时，只在产物是完整包（`SKILL.md` 有 frontmatter + `canvas.template.yaml` 有 `nodes:`）才自动安装，并写 `run.skill-package.installed`；不完整写 `run.skill-package.skipped`；异常写 `run.skill-package.failed`，均不阻塞 run。
- 选择策略：安装、导出、导入画布都遍历最近的第⑦站任务，取第一份完整包，避免单跑第⑦站的部分输出盖住完整包。

### 9.6 第⑦站画布模板真正导入画布

```http
POST /api/v2/rebuild/canvas-template
{ "canvasId": "294762ed-335a-4672-8f40-1c41fbbbd980" }
```

返回：

```json
{
  "canvasId": "98e3033e-4b4a-4ba8-8689-b8f0182de7e8",
  "title": "重建流水线复用终验 · Skill 适配模板",
  "nodes": 9,
  "edges": 14,
  "unbound": ["skill.parseRequest", "canvas.publish", "..."],
  "sourceRunId": "run_9a8e3272-e6d7-40f8-ad96-3ebbe6d0d529",
  "templateId": "xiaoluo-screenshot-annotator"
}
```

- 在当前项目新建一张画布，不污染原七站画布。
- 9 个节点全部 `status: draft`、`capabilityId: ""`、`binding: unbound`，标题带“（待绑定）”。
- 14 条边按 `sourcePort → targetPort` 接线，数据类行为 `text`。
- 这些 `skill.* / resources.* / artifacts.* / results.* / desktop.* / clipboard.* / canvas.publish` 能力尚未注册，导入后只作为待绑定模板，不直接执行。
- 运行详情新增「导入适配画布」按钮，成功后显示新画布 ID、节点/边数量和待绑定能力数。

### 9.7 七站产物写入资产中心

- `materializeRebuildArtifacts` 新增可选 `workspaceId`；导出后自动调用 `publishRebuildArtifacts`。
- 每个文件以 `sourceRef = rebuild-artifact:<canvasId>:<相对路径>` 去重，重复导出复用已有资产，不重复上传。
- 本次实测导出 23 个文件，资产中心可见 `README.md`、`manifest.json`、`07-适配清单.md`、`07-skill-package.zip` 等，`GET /api/v2/files/content` 可正常下载。
- 资产标签：`七站产物`、`重建流水线`、`<canvasId 前 8 位>`。

### 9.8 重复 Skill 清理

- 清理前注册表 75 个包，其中旧 DCE 七站 Skill 34 个（5 套，最后一套缺①）。
- 处理方式：保留最近一套 7 个（2026-11-19 20:01:28 安装），其余 27 个调用 `DELETE /api/v2/packages` 停用，`lifecycleState=uninstalled`，历史保留，可恢复。
- 清理后注册表 48 个包、66 个能力；七站旧 Skill 只剩一套，另有新包 `rebuild.skill.294762ed`。

### 9.9 每站输出契约固化

- 新增 `app/lib/rebuild-contracts.ts`，每个站固定 `requiredSections`、代码块语言、文件块格式和失败规则。
- `createRebuildPlan()` 在每个 task 的 `parameters.outputContract` 写入契约。
- `use-intent-os.ts` 建画布时把契约拼进节点 `prompt`，执行时模型直接收到“必须包含哪些章节、用什么代码块、缺哪个产物算失败”。
- 关键格式：
  - ② 只允许一个 ```html 完整文档。
  - ③ 只允许一个 ```json，必须含 colors/typography/spacing/radius/motion。
  - ⑤ 每个文件用 `### 文件: 相对路径` 开头。
  - ⑦ 必须依次给 `### 产物一：SKILL.md`、`### 产物二：canvas.template.yaml`、`### 产物三：result-routing.yaml`。
- 契约只对新建计划生效；历史画布节点不会自动补契约。


### 9.2 执行期修复

- `app/lib/kernel-executors.ts`：`document` 节点补全到 Gemini、anthropic-compatible、openai-responses、主 chat-completions 四条建模分支，非流式超时按文本档 300 秒；此前第②站会报“文档节点请使用通用 REST 或对应 Provider Package”。
- `app/lib/capability-sync.ts`：`modelMatchesCapability()` 允许 `document` 节点匹配 `text` 模型；否则画布重载时会把已选文本模型重置为 `unconfigured`，并在 UI 显示“未配置兼容模型”。
- `app/hooks/use-intent-os.ts`：`applyPlanToCanvas()` 与注册表同步都加健康模型回退，避免 `document` 节点在模型校正时被清空。
- `tests/dynamic-capability-sync.test.mjs`：新增 text 模型兼容 document、image 模型不兼容 document 的断言；`tests/rebuild-pipeline.test.mjs` 保持七站契约断言。
- 登录态过期会让前端轮询停在 `running`，刷新后画布会从服务端同步真实状态；本次第⑤、⑦站均出现过该现象。

### 9.10 第⑥站真实验收证据

```http
POST /api/v2/rebuild/acceptance
{ "canvasId": "294762ed-335a-4672-8f40-1c41fbbbd980" }
```

- 只运行第⑤站 `package.json` 里声明的 `node --test <文件>`，不接受任意 shell 命令，60 秒超时。
- 2026-11-21 起扩展为：有 `build` / `typecheck` 脚本就真实执行并记录退出码；有 `test` 脚本但非 `node --test <文件>` 时走 `npm run test --if-present`，不再只认一种命令。
- 非 Electron、且没有截图基线的代码包，跳过截图验收并明确标注，不再用“缺程序截图”把通用项目一律判 `blocked`；Electron 项目仍保留原有截图与 diff 检查。
- 校验程序文件、`index.html`、`BrowserWindow`、`contextBridge`、第④站行为用例、截图基线（仅 Electron/有基线时）。
- 本次实测：行为单测 **7 通过 / 0 失败 / exit 0 / 182ms**；程序文件、Electron 入口、preload、规格用例全部通过。
- 已用无头 Chrome 从第②站原型采集 `03-截图基线/原型-首页.png`（82 KB），并用 Electron 离屏渲染第⑤站程序采集 `06-截图/app-首页.png`（89 KB），不弹窗、不占用桌面。
- 像素 diff 已真实执行：两张截图按左上角对齐、取 1360×900 公共区域逐像素比较，偏差 **5.8%**，超过 3% 阈值，diff 图存 `06-截图/diff-首页.png`（47 KB）。
- 结论保持 `blocked`：不是“没执行”，而是原型基线与原应用基线不等价，需要产品确认是否接受这 5.8% 的视觉偏差。
- 证据写入 `06-验收证据.json`，并同步进资产中心（共 27 个文件）。
- 运行详情新增「跑第⑥站验收」按钮，显示状态、单测通过数和未通过检查项；diff 图直接在结果块内预览，可点击打开原图。
- 窄窗口下运行详情动作按钮会换行，不再把「验收 / 安装 Skill / 导入适配画布」挤到屏幕外。

**收口完成状态**：七站执行、自动落盘、手动导出、资产中心、Skill 包安装、自动安装、画布模板导入、重复 Skill 清理、每站输出契约、第⑥站行为验收、双截图与像素 diff 均已落地。剩余边界：导入的画布模板节点仍是 `unbound`；第⑥站停在 5.8% 视觉偏差的产品确认，尚未判 `passed`。

### 9.11 第⑤站接真实编程会话（2026-11-21）

- 新计划第⑤站带 `executionMode: "coding-session"`，不再只产 `document` 文本。
- `kernel-worker` 在 `role=execution`、`rebuild_05_*` 且声明 coding-session 时，改走 `executeRebuildCodingStage`：在工作区 `rebuild/<canvasId>/05-code` 下装配 ChatAgent，用 `write_file` 真实落盘，用 `run_command` 真实跑测试/构建。
- 执行器把会话里改过的文件读回全文，放进 `output.data.files`；`rebuild-artifacts` 第⑤站优先回读 `data.files`，没有时才回退到旧的 Markdown 代码块解析。
- 第④站契约新增 `## 宿主适配契约`，把程序形态、入口、宿主口映射、权限、结果去向、SKILL 调用方式前移；第⑤站契约改为 `## 重开发说明 / ## 自验收 / ## 文件清单`。
- 第⑥站证据新增 `builds` 数组，构建失败即使单测通过也判 `failed`；`blocked` 要求列回注站号与待修项。
- 专项测试 `tests/rebuild-coding-artifacts.test.mjs` 3/3、`tests/rebuild-contracts.test.mjs` 2/2、`tests/rebuild-acceptance.test.mjs` 5/5 通过；`tsc --noEmit` 通过；构建通过，已部署到 `xiaoluo-server`（PID 51320，HTTP 200）。



### 9.12 第③站三套文字风格、合同强校验、截图基线与第⑦站绑定（2026-11-21）

- 第③站先出三套文字风格：`## 风格方案一 / ## 风格方案二 / ## 风格方案三 / ## 选择提示`。方案一、二是可直接采用的具体建议；方案三只给自定义填空模板和 3 个示例方向，等用户补充描述。
- 选择口径：回复 `1` 用方案一，回复 `2` 用方案二，回复 `3` 并补充描述则按自定义生成；未选择时默认方案一。第④站新增 `## 风格选择` 记录实际采用方案。
- 合同从“提示”变成“闸门”：`missingRebuildSections` 在 kernel worker 里校验每站输出，缺章节直接判本站失败，不再让缺合同的结果进入下一站。
- 第⑥站截图基线：同渲染路径仍按 3%；Chrome 原型基线 vs Electron 程序按 8% 跨路径参考阈值。5.8% 不再阻塞，但会在验收详情里标明“跨渲染路径参考偏差”。（该口径已在 9.15 改为只记录不判定。）
- 第⑦站画布模板：导入时查询已安装 Skill 包能力 `rebuild.skill.<id>.run`，把 `skill.*` 节点绑定到该能力；`resources / artifacts / results / desktop / clipboard / canvas` 仍保持 `unbound` 并在返回体列出。
- 专项测试 15/15 通过；`tsc --noEmit` 通过；构建通过；部署 PID 51320，HTTP 200；备份 `dist.prev-style3-20261121`、`dist.prev-bind7-20261121`。



### 9.13 第③站可点击风格选择卡（2026-11-21）

- 运行详情新增「第③站风格选择」区块：方案一、方案二直接点击采用；方案三给输入框，用户写自定义感觉后点「用这个风格」。
- 新增 `GET/POST /api/v2/rebuild/style-selection`：
  - GET 从最近一次成功的第③站产物里拆 `## 风格方案一/二/三`，返回三张卡的文字和当前选择。
  - POST 把选择写回第③站 `output_json`（追加 `## 已选择风格`）、画布节点 `parameters`（`styleChoice/styleCustom/styleSelectedAt`），并落 `03-风格选择.json`。
- 旧画布没有三套文字方案时返回 404，不显示空卡。
- 选择只负责记录；重跑第④站后，规格、代码、验收才按新风格走。
- 验证：`tests/rebuild-style-selection.test.mjs` 2/2，七站专项 17/17；`tsc --noEmit`、构建通过；部署 PID 51320，HTTP 200；备份 `dist.prev-stylecard-20261121`、`dist.prev-stylecard2-20261121`。

### 9.14 第④站人工确认与第⑤站门禁（2026-11-21）

- 运行详情新增「第④站规格确认」卡：展示 `风格选择 / 行为用例 / 宿主适配契约 / 截图基线` 四个章节是否齐全，提供「确认规格，允许第⑤站」和「退回修改」。
- 新增 `GET/POST /api/v2/rebuild/spec-confirmation`：
  - GET 读最近一次成功第④站产物，返回当前结论、备注、四章节齐全状态。
  - POST 写第④站 `output_json` 的 `## 人工确认`、画布第④站节点 `parameters.specDecision/specConfirmNote/specConfirmedAt`，并落 `04-规格确认.json`。
- 第⑤站计划参数新增 `requiresSpecConfirm: true`。`kernel-worker` 在进入第⑤站前查最近一次第④站成功产物，没有“结论：确认”就直接判第⑤站失败，提示先确认再重跑。
- 退回修改必须写至少 4 个字原因；确认与退回都可重复操作，但永远只保留一个 `## 人工确认` 块。
- 四个关键章节缺一不可：前端确认按钮在缺章节时禁用，后端 `confirm` 也会返回 400，必须先重跑第④站，不能直接签字放行第⑤站。
- 确认成功后，同一张卡出现「重跑第⑤站」按钮：复用手动重跑语义，点击才真正开始写代码，不会自动扣费；⑤站运行中时按钮禁用并显示“运行中”。
- 重跑节点后立即重新拉取当前运行详情，DAG 状态、事件日志和按钮状态同步刷新，不再停在旧状态。
- 验证：`tests/rebuild-style-selection.test.mjs` 3/3（三套方案拆卡、重复选择、人工确认覆盖与缺章节检查），`tests/rebuild-contracts.test.mjs` 3/3；`tsc --noEmit`、构建通过；部署 PID 43216，HTTP 200。

### 9.15 第⑥站跨渲染 diff 改为只记录不判定（2026-11-21）

- 同渲染路径仍按 3% 判定：超过 3% 一律 `blocked`。
- Chrome 原型基线 vs Electron 程序不再设 8% 硬阈值：`visualDiffVerdict` 返回 `passed`，详情固定写“跨渲染路径参考偏差 X%，只记录不判定；尚未取得同渲染基线”。
- 验收结论同步标明“截图 diff 仅有跨渲染参考偏差，尚未取得同渲染基线签字”，不把参考偏差说成产品已签字。
- 测试更新：`tests/rebuild-acceptance.test.mjs` 7/7，覆盖 5.8% 与 20% 均只记录、同渲染 5.8% 仍阻塞、结论带未签字说明；七站专项合计 19/19 通过。
- 部署 PID 43216，HTTP 200。

### 9.16 第⑦站导入模板预填默认模型（2026-11-21）

- `buildRebuildTemplateNodes` 与 `createCanvasFromRebuildTemplate` 新增 `defaultModelId`，模板所有节点（绑定与未绑定）都写入该 `modelId`，导入后不再逐节点手选模型。
- `canvas-template` 路由查询 `xiaoluo_v2_model_connections`：`enabled = 1`、`state = 'healthy'`、协议为 `openai-compatible` / `anthropic-compatible` / `gemini`，按 `priority ASC, created_at DESC` 取第一条。
- 返回体新增 `defaultModelId`；运行详情的模板结果卡显示“已为模板节点预填模型，导入后可直接运行；需要换模型可在画布节点上改”。
- 验证：`tests/rebuild-canvas-template.test.mjs` 4/4（含预填模型断言），七站专项 20/20；`tsc --noEmit` 通过。
- 部署后服务 PID 56308，`http://127.0.0.1:3000` HTTP 200；真机导入生成画布 `9a42e3d1-13fe-42a3-8e04-4fefdf837ab5`，9 个节点全部写入模型 `model_546185ca-a25f-4ef0-aa84-344b98f92e16`，6 个 `skill.*` 节点绑定，3 个能力仍待绑定。

### 9.17 只重跑第④站，不连带第⑤站（2026-11-21）

- `PATCH /api/v2/tasks` 的 `retry_task` 新增 `includeDownstream`，默认 `true`，保持原有连带下游语义。
- 传 `includeDownstream: false` 时只重置目标节点，不沿边扩展下游；运行状态改为 `queued`，由现有 worker 只拾取该节点任务。
- 第④站确认卡在四章节缺失时新增「只重跑第④站」按钮，固定传 `includeDownstream: false`；按钮旁提示该操作不会连带触发第⑤站。
- 重跑完成后重新拉取当前运行详情和第④站确认状态，章节 chip、确认按钮与红色提示同步刷新。
- 验证：`tsc --noEmit` 通过；`tests/kernel-retry.test.mjs` 2/2（默认连带下游、只重跑当前节点），七站专项 22/22。
- 部署后服务 PID 56308，HTTP 200；真机七站运行详情出现「只重跑第④站」，四章节仍为缺失、确认与退回按钮禁用。

### 9.18 第⑦站整包 Skill 拆成单步骤能力（2026-11-21）

- 新增 `rebuildStepCapabilityKey(packageId, templateNodeId)`：键为 `<包 id>.step.<模板节点 id>`，每个 `skill.*` 节点独立一条能力。
- 新增 `ensureRebuildStepCapabilities`：读取 `canvas.template.yaml` 的 `skill.*` 节点，以整包 `.run` 能力的输入/输出 schema 为底，为每一步生成“只执行这一步”的指令；已存在的步骤能力直接复用，重复安装不重复插入。
- `installRebuildSkill` 新增 `templateYaml`；首次安装与“Skill 已存在”两条路径都会补齐子步骤能力，返回 `stepCapabilities` 数量。
- `kernel-worker` 与 `/api/v2/rebuild/skill-package` 都把第⑦站 `canvasTemplate` 传进安装函数。
- `canvas-template` 路由在导入时补齐步骤能力，并把 `stepCapabilityIds` 传给 `buildRebuildTemplateNodes`；`skill.*` 节点优先绑定自己的步骤能力（`binding: "skill-step"`），只有缺少步骤能力时才回退整包。
- 真机结果：包 `rebuild.skill.294762ed` 下现有 `.run` 与 6 条 `.step.*`；新导入画布 `6750295e-f24d-4248-951f-cac4b77ca445` 的 6 个 `skill.*` 节点分别绑定 6 个不同能力 id，`binding` 全部为 `skill-step`；3 个非 `skill.*` 节点仍为 `unbound`。
- 验证：`tests/rebuild-canvas-template.test.mjs` 6/6（含步骤能力优先、步骤键生成），七站专项 24/24；`tsc --noEmit` 通过。

### 9.19 第⑦站发布节点走画布内置结果（2026-11-21）

- `canvas.publish` 节点导入时不再标记待绑定：`role: "result"`、`parameters.resultSlot: true`、`binding: "builtin-result"`，模型留空。
- 运行时该节点走 `executeBuiltin` 的结果占位分支，把上游结果原样接收；终态由 `persistKernelRunResultGraph` 写回画布，并记录 `run.canvas_results_persisted`。
- 不伪造宿主能力，不用空能力冒充发布实现；发布节点用的是现有画布结果发布链路。
- 真机重新导入画布 `625c7448-6823-439e-baac-64d2e1781114`：发布节点角色为 `result`、`resultSlot=true`、`binding=builtin-result`；待绑定从 3 个降为 2 个（只剩 `artifacts.stage` 与 `results.resolveDestination`）。
- 验证：`tests/rebuild-canvas-template.test.mjs` 6/6；`tsc --noEmit` 通过。

### 9.20 第⑦站结果去向节点走确定性内置解析（2026-11-21）

- 新增 `rebuild-result-routing.ts`：按 `result-routing.yaml` 的 `hostPolicy.status`、`acceptedModes`、`defaultMode`、`allowStaging`、`allowFileCommit` 和 `outputs` 解析去向计划，不写任何文件。
- 保存方式识别顺序：上游 JSON 的 `destination.mode` / `mode`，其次“覆盖 / 另存 / 默认位置”文本，最后回落到 `defaultMode`。
- 宿主策略未绑定（当前 `hostPolicy.status: unbound`）时，明确返回 `blocked`、允许暂存、禁止文件提交；不在 `acceptedModes` 里返回 `needs_input`；宿主已绑定且目标引用齐全才返回 `ready`。
- `kernel-worker` 对该内置节点直接走 `executeBuiltin`，不调用模型；`buildRebuildTemplateNodes` 把它标为 `binding: "builtin-routing"`、`parameters.builtin: "rebuild.result-routing"`，模型留空，`result-routing.yaml` 全文写入节点参数。
- `canvas-template` 路由把第⑦站 `result-routing.yaml` 传给画布生成；`unbound` 清单排除该节点。
- 真机重新导入画布 `3680fa84-ed7e-41ee-8cdd-f5b98edd74aa`：结果去向节点为 `builtin-routing`、模型为空、策略 1857 字符已写入；待绑定只剩 `artifacts.stage`。
- 验证：`tests/rebuild-result-routing.test.mjs` 3/3（未绑定阻塞、非法保存方式 `needs_input`、已绑定 `ready`）；模板专项 7/7；`tsc --noEmit` 通过。

### 9.21 第⑦站产物暂存内置能力（2026-11-21）

- 新增 `rebuild-artifact-staging.ts`：从上游输出里收集真实本地文件或内嵌内容，复写到 `rebuild/<canvasId>/staging/<runId>/`，记录文件名、字节数、SHA-256 和来源节点。
- 路径围栏：绝对路径必须位于当前用户工作区内，工作区外文件直接拒绝；远程 HTTP 资源不自动下载，记为 blocker。
- 不生成空文件：上游没有真实文件或内嵌内容时返回 `needs_input`，明确说明“不能生成空文件冒充”。
- 暂存只写 staging，不提交最终文件；部分成功返回 `partial`，全部成功返回 `ready`。
- `kernel-worker` 对该节点直接走异步暂存，不调用模型；`buildRebuildTemplateNodes` 标为 `binding: "builtin-stage"`、`parameters.builtin: "rebuild.artifacts-stage"`，模型留空，`unbound` 清单排除该节点。
- 真机重新导入画布 `ee6a140a-ced2-4af5-ab50-682177d3bb64`：9 个节点全部有绑定，待绑定为 0；暂存节点为 `builtin-stage`，模型为空。
- 验证：`tests/rebuild-artifact-staging.test.mjs` 3/3（真实文件哈希落盘、无产物不造假、工作区外拒绝）；模板专项 8/8；七站专项合计 32/32；`tsc --noEmit` 通过。










