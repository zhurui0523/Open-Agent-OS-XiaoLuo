/**
 * 小逻 v3 —— 对话型 Agent 工具面（worker tools，Codex 化）
 *
 * 与 v2 规划型的根本区别：
 *  - 没有 plan_to_canvas / run_nodes / finish——不做"先计划、再确认、再执行"的仪式；
 *  - 小逻边聊边干：要代码就写代码（write_code），要看效果就预览（preview_code），
 *    要图片视频就直接派画布节点（generate_media），信息不够就反问（ask_user）。
 *  - 治理仍然在：每轮步数预算、失败熔断、中断保留——只是不再以"计划"为单位。
 *
 * 路线图②补全：新增文件/命令/git/网页/多视角工具，全部按宿主能力动态注册
 * （角色隔离在注册层：未实现的口 → 对应工具不注册，模型看不到也不会试）。
 */

import type { GitOp, McpToolInfo, Modality } from "./types";

// ---------- 工具名 ----------

export type ChatToolName =
  | "write_code" //     写代码：产出文件集 → 对话流显示代码卡
  | "preview_code" //   预览代码效果：HTML 类产物沙箱渲染 → 预览卡
  | "publish_plugin" // 发布插件：最近代码产物安装到插件台（宿主给了 publishPlugin 口才注册）
  | "read_current_program" // 读当前产物：最近 write_code 产物的文件全文
  | "generate_media" // 直接派画布节点生成（图片/视频/音频/文档/文本）
  | "ask_user" //       反问：挂起等老板回答
  | "web_search" //     联网检索（可选口，未实现则不注册）
  | "read_file" //      读文件（fs 口）
  | "list_dir" //       列目录（fs 口）
  | "grep_files" //     内容搜索（fs 口：正则逐行）
  | "find_files" //     文件名搜索（fs 口：正则）
  | "write_file" //     写文件（fs 口；老板环境内的真实落盘）
  | "move_file" //      移动/改名（fs 口带 movePath 才注册；P2-7）
  | "delete_file" //     删除（fs 口带 deletePath 才注册；需先看过 + confirm）
  | "dispatch_subagent" // 只读研究子 Agent（宿主给 subagent 口才注册；P1-5）
  | "run_command" //    受控命令（command 口，建议接 sandbox 分级闸门）
  | "code_mode" //      长驻代码会话：同一 REPL 里连续执行 JS/Python，变量与状态保留
  | "write_stdin" //    交互会话续写（command 口 startSession/writeSession，无会话口时不注册）
  | "list_sessions" //  交互会话清单（command 口带 listSessions；退出码/剩余 TTL 一目了然）
  | "start_service" //  启动长驻服务（service 口：dev server 等）
  | "stop_service" //   停止服务
  | "service_status" // 查询服务状态与日志尾部
  | "git" //            仓库操作（git 口：status/log/diff/commit）
  | "browse_page" //    网页浏览（browser 口，正文提取后入证据账本）
  | "debate_ideas" //   多视角碰撞（复用 callLLM，无额外适配器，常注册）
  | "add_memory" //      长期记忆：记入老板偏好/约定（memory 口存在时常注册）
  | "deploy_program" //  把最近代码产物落到本机工作区（deploy 口：桌面端本地通道）
  | "package_program" // 组包交付：文件树+manifest+交付说明落盘 deliveries/（fs 口存在时注册）
  | "locate_local_service" // 系统级定位：按端口查本机监听进程的可执行路径与启动命令
  | "query_ledger" //   查账本：证据引用与动作日志（纯内部账本，常注册）
  | "review_code" //    多维代码审查：对当前产物做 正确性/安全/健壮性/性能/可维护性 审查（LLM） // REVIEW-TS
  | "ssh_exec" //       SSH 远程执行：在远程主机跑命令（系统 OpenSSH，只密钥认证；整桌口开关门控） // SSH-TS
  | "inspect_screen" //  截屏自检：截内嵌浏览器/整窗画面，图片入模型上下文（视觉口）
  | "render_screenshot" // 服务端无头浏览器截图：url/工作区 HTML → 图片回灌模型（不依赖桌面客户端）
  | "verify_preview" // 服务端无头浏览器行为验证：交互步骤+断言 → 功能类验收的实测证据
  | "tool_search" //     工具检索：按任务描述找到该用哪个工具（P1-5）
  | "collab_board" // 协作板：定向留言 / 产物交接 / 升级老板 / 收件箱已读
  | "discover_capabilities" // 能力发现：按任务检索工作区已安装的 Skill/Agent/Workflow/App/Plugin 等统一能力
  | "context_meter" //   上下文自省：查当前用量百分比，自己决定要不要先压缩（P1-5）
  | "operate_ui" //      真鼠标：内嵌浏览器内点击/输入/滚动/按键（视觉口）
  | "read_browser_dom" // 页面快照：URL/正文/可交互元素坐标（视觉口；纯文本模型的眼睛）
  | "navigate_browser" // 自主导航：把 URL 开进浏览器页签（视觉口）
  | "desktop_screenshot" // 整桌截屏（整桌口：默认关闭，需老板开启开关）
  | "desktop_operate" //  整桌键鼠：点击/输入/按键/滚动（整桌口：默认关闭，需老板开启开关）
  | "desktop_inspect" // 整桌语义：UI Automation 枚举窗口/控件树，按 名称/AutomationId/控件类型 定位并 invoke/setvalue/focus（整桌口） // UIA-TS
  | "web_navigate" //   外部浏览器：把 URL 开进系统 Edge/Chrome（CDP，登录态复用）
  | "web_dom" //        外部浏览器：DOM 快照（选择器+坐标）或纯正文
  | "web_screenshot" // 外部浏览器：截图入模型上下文（看图验收外部网页）
  | "web_operate" //    外部浏览器：按 CSS 选择器 click/type/scroll/key
  | "web_eval" //       外部浏览器：页面上下文执行 JS 取值
  | "web_record" //     外部浏览器：录制演示转技能（start/stop/save/list/delete） // RECORD-TS
  | "web_replay" //    外部浏览器：回放已录技能（按名或内联 steps） // RECORD-TS
  | "apply_patch" //   结构化补丁：@@ 上下文锚点，一次调用可 update/add/delete 多文件 // PATCH-TS
  | "app_bridge"; //   软件适配器：控制 FreeCAD / Blender / Inkscape 等已注册软件

// ---------- 工具参数 ----------

export interface WriteCodeArgs {
  files: Array<{ path: string; language: string; content: string }>;
  entryFile?: string;
  notes?: string;
}

export interface PreviewCodeArgs {
  /** 指定预览某个文件（缺省 = 入口文件） */
  file?: string;
}

/** 把最近一次 write_code 产物发布成插件并安装到插件台 */
export interface PublishPluginArgs {
  /** 插件名称（显示在插件台） */
  name: string;
  /** 插件说明（可选，缺省「由小逻生成的插件：名称」） */
  description?: string;
}

export interface PublishPluginResult {
  packageKey: string;
  version: string;
  name: string;
  entryPath: string;
  message: string;
}

export interface GenerateMediaArgs {
  modality: Exclude<Modality, "code">;
  prompt: string;
  skillId?: string;
  /** 老板显式指定模型时透传，禁止静默回退（既有决策） */
  modelId?: string;
  /** 参考素材地址（图生图/参考素材场景） */
  referenceAssets?: string[];
}

export interface WebSearchArgs {
  query: string;
}

export interface ReadFileArgs {
  path: string;
  /** 窗口起始行（1 起；大文件分页用） */
  offset?: number;
  /** 读取行数（默认 500，上限 2000） */
  limit?: number;
}

export interface GrepFilesArgs {
  /** 正则（不区分大小写） */
  pattern: string;
  /** 搜索子目录（缺省全工作区） */
  path?: string;
  maxResults?: number;
}

export interface FindFilesArgs {
  /** 文件名匹配正则 */
  name: string;
  path?: string;
  maxResults?: number;
}

export interface ListDirArgs {
  path: string;
}

export interface WriteFileArgs {
  path: string;
  content: string;
}

export interface InspectScreenArgs {
  /** 截取区域：browser=内嵌浏览器面板（默认），window=整个客户端窗口 */
  region?: 'browser' | 'window';
}

export interface OperateUiArgs {
  op: 'click' | 'dblclick' | 'type' | 'scroll' | 'key';
  /** 窗口坐标（read_browser_dom 返回坐标可直接用；iframe 内坐标配 frameUrl 自动换算） */
  x?: number;
  y?: number;
  text?: string;
  /** 按键或组合键：enter / tab / escape / ctrl+a / ctrl+enter 等 */
  key?: string;
  dx?: number;
  dy?: number;
  /** 坐标来自某 iframe 内快照时传其 URL 片段，系统自动加 iframe 偏移 */
  frameUrl?: string;
}

export interface ReadBrowserDomArgs {
  /** 目标 frame 的 URL 片段（缺省取最深 frame） */
  urlMatch?: string;
}

export interface NavigateBrowserArgs {
  url: string;
}

export interface DesktopOperateArgs {
  op: 'click' | 'dblclick' | 'rightclick' | 'type' | 'scroll' | 'key';
  /** 屏幕绝对坐标（以 desktop_screenshot 返回的 width/height 为准） */
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  dx?: number;
  dy?: number;
}

/** UIA 桌面控件语义识别参数（desktop_inspect） */
export interface DesktopInspectArgs {
  /** windows=枚举顶层窗口 tree=dump控件树 find=按条件查控件 invoke=语义点击 setvalue=语义赋值 focus=聚焦 */
  action: 'windows' | 'tree' | 'find' | 'invoke' | 'setvalue' | 'focus';
  /** 目标窗口/进程 pid（tree/find/invoke/setvalue/focus 用；来自 windows 结果） */
  pid?: number;
  /** 控件/窗口名称（包含匹配） */
  name?: string;
  /** 控件 AutomationId（精确匹配，最稳） */
  automationId?: string;
  /** 控件类型（Button/Edit/CheckBox/MenuItem/... 精确匹配） */
  controlType?: string;
  /** tree 递归深度（默认 6） */
  depth?: number;
  /** 返回上限（默认 80） */
  max?: number;
  /** setvalue 的文本 */
  text?: string;
}

export interface WebNavigateArgs { url: string; }
export interface WebDomArgs { mode?: 'dom' | 'text'; max?: number; }
export interface WebEvalArgs { js: string; awaitPromise?: boolean; }
export interface WebOperateArgs {
  op: 'click' | 'dblclick' | 'type' | 'scroll' | 'key';
  /** CSS 选择器（优先；DOM 路线抗布局变化，来自 web_dom） */
  selector?: string;
  /** 选择器缺省时的视口坐标兜底 */
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  dx?: number;
  dy?: number;
  /** type 时是否先清空原值 */
  clear?: boolean;
}

/** 演示录制参数（web_record） */
export interface WebRecordArgs {
  /** start=开始录制 stop=停止并取回步骤 save=把最近录制/传入steps存成命名技能 list=列技能 delete=删技能 */
  op: 'start' | 'stop' | 'save' | 'list' | 'delete';
  /** save/delete 的技能名 */
  name?: string;
}
/** 单条录制步骤（回放用） */
export interface WebReplayStep {
  type: 'navigate' | 'click' | 'type' | 'key';
  url?: string;
  selector?: string;
  value?: string;
  text?: string;
  key?: string;
  x?: number;
  y?: number;
}
/** 回放参数（web_replay） */
export interface WebReplayArgs {
  /** 已存技能名（优先） */
  name?: string;
  /** 或内联步骤 */
  steps?: WebReplayStep[];
  /** 每步间隔毫秒（默认 250） */
  stepDelay?: number;
}

/** 多维代码审查参数（review_code） */
export interface ReviewCodeArgs {
  /** 只审某个文件（缺省审当前全部产物） */
  file?: string;
  /** 审查重点（可选，如"重点看并发安全"） */
  focus?: string;
}

/** 页面行为验证参数（verify_preview） */
export interface VerifyPreviewArgs {
  url?: string;
  file?: string;
  width?: number;
  height?: number;
  waitMs?: number;
  steps: Array<{
    action: "click" | "fill" | "select" | "press" | "assertText" | "assertNotText" | "assertVisible" | "wait";
    selector?: string;
    text?: string;
    value?: string;
    expected?: string;
    waitMs?: number;
    timeoutMs?: number;
    label?: string;
  }>;
}

/** SSH 远程执行参数（ssh_exec） */
export interface SshExecArgs {
  /** 远程主机名或 IP */
  host: string;
  /** 要在远程执行的命令（op=test 时可省略，只探连通） */
  command?: string;
  /** 登录用户（缺省用 ssh 默认） */
  user?: string;
  /** 端口（缺省 22） */
  port?: number;
  /** 私钥文件路径（只支持密钥认证，不支持密码） */
  identityFile?: string;
  /** 超时毫秒（默认 30000，上限 300000） */
  timeoutMs?: number;
  /** exec=执行命令（默认）test=只探连通性 */
  op?: 'exec' | 'test';
}

export interface RunCommandArgs {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  /** 后台长任务：转服务通道跑（不受命令超时限制），service_status 查日志、stop_service 终止 */
  background?: boolean;
  /** 交互会话：开一个 stdin 常驻进程，返回 sessionId，后续用 write_stdin 续写 */
  interactive?: boolean;
  /** 真终端（第 3 项 PTY）：interactive=true 时优先开 ConPTY / openpty，让程序看到 isatty=true；宿主没装 node-pty 会如实降级并回流原因 */
  pty?: boolean;
}

export interface WriteStdinArgs {
  /** run_command(interactive=true) 返回的会话 id */
  session: string;
  /** 要写进标准输入的一行（省略 = 只轮询新增输出，不打字） */
  input?: string;
  /** 等输出的最长毫秒数（默认 1500，输出一静默就提前返回） */
  waitMs?: number;
  /** 写完收尾：关闭会话并回收进程 */
  close?: boolean;
}

export interface GitArgs {
  op: GitOp;
  repoPath: string;
  /** commit 时必填 */
  message?: string;
  /** log 条数上限（默认 10） */
  limit?: number;
  /** checkout/merge 的目标（分支名） */
  ref?: string;
}

export interface BrowsePageArgs {
  url: string;
}

export interface DebateIdeasArgs {
  topic: string;
  /** 视角列表（缺省自动三视角） */
  viewpoints?: string[];
  /** viewpoints=多视角碰撞（默认）；roles=角色辩论+投票裁决 */
  mode?: "viewpoints" | "roles";
  /** 角色列表（仅 roles 模式）：可传角色 id（researcher/coder/reviewer/coordinator）或自定义角色名 */
  roles?: string[];
  /** roles 模式是否投票（默认 true） */
  vote?: boolean;
}

/** setup_service 工具参数：本地服务搭建 */
export interface SetupServiceArgs {
  kind: "web" | "static" | "mysql" | "postgres" | "redis" | "mongodb" | "generic";
  name?: string;
  port?: number;
  path?: string;
  database?: string;
  command?: string;
}

// ---------- 工具 schema（OpenAI function-calling 格式） ----------

export interface StartServiceArgs {
  command: string;
  /** 存活时长毫秒（默认 30 分钟，最长 4 小时） */
  ttlMs?: number;
  /** 工作目录（相对本地工作区；deploy_program 返回的目录） */
  cwd?: string;
}

export interface DeployProgramArgs {
  /** 本机程序目录名（可选；缺省用程序名生成） */
  name?: string;
}

export interface StopServiceArgs {
  id: string;
}

export interface ServiceStatusArgs {
  id?: string;
}

export interface AddMemoryArgs {
  /** 记忆内容：一句简洁的陈述 */
  text: string;
}

export interface PackageProgramArgs {
  /** 交付包目录名（可选） */
  name?: string;
  /** 任务目标一句话（写进 manifest） */
  goal?: string;
}

export interface QueryLedgerArgs {
  /** 查哪本账（默认 all） */
  scope?: "all" | "evidence" | "journal";
  /** 条数（默认 10，上限 30） */
  limit?: number;
}

export interface TodoWriteArgs {
  /** 全量任务清单（每次传完整列表，幂等覆盖） */
  todos: { id: string; content: string; status: "pending" | "in_progress" | "complete" }[];
}

export interface EditHunkArg {
  /** 要替换的原文片段（唯一定位即可，缩进/行尾空白差一点能容错命中） */
  oldText: string;
  /** 替换后的新文本 */
  newText: string;
}

export interface EditFileArgs {
  /** 文件相对路径（工作区内） */
  path: string;
  /** 单处编辑：要替换的原文（在全文里唯一命中） */
  oldText?: string;
  /** 单处编辑：替换后的新文本 */
  newText?: string;
  /** 多处编辑：一次传完，全部命中才写盘（有一处对不上就整批不改） */
  hunks?: EditHunkArg[];
}

export interface ApplyPatchArgs {
  /** Codex 式补丁文本：*** Begin Patch / *** Update File / @@ / ' ' '+' '-' / *** End Patch */
  patch: string;
}

export interface LoadSkillArgs {
  /** 技能名（能力清单【技能库】里的名字） */
  name: string;
}

export interface InstallPluginArgs {
  /** 插件包 zip 的工作区相对路径（如 uploads/xxx.zip） */
  zipPath: string;
}

export interface RepoMapArgs {
  /** 起始目录（工作区相对路径，默认根目录） */
  path?: string;
  /** 递归深度（默认 3，上限 5） */
  depth?: number;
  /** 跳过缓存强制重扫 */
  refresh?: boolean;
}

export interface SaveSkillArgs {
  /** 技能名（kebab-case，如 static-site-deploy） */
  name: string;
  /** 一句话说明这技能干什么 */
  description: string;
  /** 什么场景该用它（可选） */
  whenToUse?: string;
  /** 可复用的具体步骤正文（Markdown） */
  content: string;
}

const WRITE_CODE_SCHEMA = {
  type: "function",
  function: {
    name: "write_code",
    description:
      "编写或修改代码，产出完整文件集（每个文件带路径、语言、全文）。写完即可在对话中展示；可预览的（HTML 等）随后用 preview_code 给老板看效果。",
    parameters: {
      type: "object",
      required: ["files"],
      properties: {
        files: {
          type: "array",
          items: {
            type: "object",
            required: ["path", "language", "content"],
            properties: {
              path: { type: "string", description: "相对路径，如 index.html / src/app.ts" },
              language: { type: "string", description: "语言标识：html/css/javascript/typescript/python…" },
              content: { type: "string", description: "文件完整内容（不要截断、不要 markdown 围栏）" },
            },
          },
        },
        entryFile: { type: "string", description: "主入口文件路径（可选）" },
        notes: { type: "string", description: "使用说明：怎么运行/注意什么（可选）" },
      },
    },
  },
};

const PREVIEW_CODE_SCHEMA = {
  type: "function",
  function: {
    name: "preview_code",
    description:
      "预览最近一次 write_code 的产物效果（HTML/CSS/JS 会在沙箱里渲染出来给老板看）。仅在产物可预览时调用。",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "要预览的文件路径；缺省用入口文件" },
      },
    },
  },
};

const PUBLISH_PLUGIN_SCHEMA = {
  type: "function",
  function: {
    name: "publish_plugin",
    description:
      "把最近一次 write_code 产出的代码产物（含 HTML 入口）发布成插件并安装到插件台，装好后老板在插件台就能直接打开运行。老板说「做一个 XX 插件」「装到插件台」时，在 write_code + preview_code 之后直接调用；不用让老板手动点分享。",
    parameters: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "插件名称（显示在插件台，如「电商运营」）" },
        description: { type: "string", description: "插件一句话说明（可选）" },
      },
    },
  },
};

/** READ-PROG：读取当前对话产物全文——产物只住在对话内存里，改之前先取最新全文 */
const READ_CURRENT_PROGRAM_SCHEMA = {
  type: "function",
  function: {
    name: "read_current_program",
    description:
      "读取当前对话最新代码产物（最近 write_code 产出，含老板在代码页签的手改）的文件全文。产物只存在于对话里，可能不在工作区文件中——要修改先前产物时先用它拿最新全文，别用 find_files/read_file 到处找。",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "只返回该路径文件全文；缺省返回全部文件" },
      },
    },
  },
};

const GENERATE_MEDIA_SCHEMA = {
  type: "function",
  function: {
    name: "generate_media",
    description:
      "派画布节点生成图片/视频/音频/文档/文本。直接执行，无需计划确认；结果回流后如实告诉老板产物在哪。",
    parameters: {
      type: "object",
      required: ["modality", "prompt"],
      properties: {
        modality: {
          type: "string",
          enum: ["text", "image", "video", "audio", "document"],
        },
        prompt: { type: "string", description: "生成提示词" },
        skillId: { type: "string", description: "挂接的 Skill（能力清单里的 id，可选）" },
        modelId: { type: "string", description: "老板显式指定的模型（有则必须照用）" },
        referenceAssets: {
          type: "array",
          items: { type: "string" },
          description:
            "参考素材列表（可选）。必须传当前工作区的资产地址（/api/v2/files/content?assetId=...&workspaceId=... 或 asset://），优先直接用用户消息附件里的 media.url；不要传 127.0.0.1 静态服务地址、本地文件路径或临时截图。",
        },
      },
    },
  },
};

const ASK_USER_SCHEMA = {
  type: "function",
  function: {
    name: "ask_user",
    description:
      "向老板提问或索要素材。仅在关键信息缺失时使用；一次最多两个问题；能从上下文推断的不要问。",
    parameters: {
      type: "object",
      required: ["question", "blocking"],
      properties: {
        question: { type: "string" },
        options: { type: "array", items: { type: "string" }, description: "候选答案（2-4 个，可选）" },
        requireAttachment: { type: "boolean", description: "需要老板上传素材" },
        blocking: { type: "boolean", description: "true=必须回答才能继续" },
      },
    },
  },
};

const WEB_SEARCH_SCHEMA = {
  type: "function",
  function: {
    name: "web_search",
    description: "联网检索资料（写报告/查事实/看最新动态时用）。返回检索摘要。",
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "检索关键词" },
      },
    },
  },
};

// ---------- Codex 化工具 schema（路线图②：按宿主能力动态注册） ----------

const READ_FILE_SCHEMA = {
  type: "function",
  function: {
    name: "read_file",
    description: "读取老板环境中的文件内容（改存量代码前先读，禁止凭猜改）。默认读前 500 行；文件较大时会带截断标记，用 offset/limit 继续翻页。",
    parameters: {
      type: "object",
      required: ["path"],
      properties: {
        path: { type: "string", description: "文件路径" },
        offset: { type: "number", description: "起始行（1 起，可选）" },
        limit: { type: "number", description: "读取行数（可选，默认 500，上限 2000）" },
      },
    },
  },
};

const LIST_DIR_SCHEMA = {
  type: "function",
  function: {
    name: "list_dir",
    description: "列出目录内容（了解项目结构的第一步；先浏览再深入读文件）。",
    parameters: {
      type: "object",
      required: ["path"],
      properties: {
        path: { type: "string", description: "目录路径" },
      },
    },
  },
};

const GREP_FILES_SCHEMA = {
  type: "function",
  function: {
    name: "grep_files",
    description:
      "在工作区文件内容里做正则搜索（不区分大小写），返回 文件:行号:内容。找代码定义、报错出处、配置项时用。",
    parameters: {
      type: "object",
      required: ["pattern"],
      properties: {
        pattern: { type: "string", description: "正则表达式" },
        path: { type: "string", description: "限定搜索的子目录（可选）" },
        maxResults: { type: "number", description: "结果上限（默认 100）" },
      },
    },
  },
};

const FIND_FILES_SCHEMA = {
  type: "function",
  function: {
    name: "find_files",
    description: "按文件名正则在工作区递归找文件，返回相对路径列表。不知道文件在哪时先用它定位，再 read_file。",
    parameters: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "文件名匹配正则" },
        path: { type: "string", description: "限定搜索的子目录（可选）" },
        maxResults: { type: "number", description: "结果上限（默认 200）" },
      },
    },
  },
};

const FUZZY_FIND_FILES_SCHEMA = {
  type: "function",
  function: {
    name: "fuzzy_find_files",
    description:
      "模糊找文件：按文件名/路径片段排序（全等 > 前缀 > 子串 > 路径子串 > 子序列），适合“我记得有这么个文件但不确定全名”。结果带分数；比 find_files 的正则更适合人话查询。",
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "文件名或路径片段（人话即可，如 weekly report、沙箱、patch）" },
        path: { type: "string", description: "限定搜索的子目录（可选）" },
        maxResults: { type: "number", description: "结果上限（默认 20，最多 200）" },
      },
    },
  },
};

const WRITE_FILE_SCHEMA = {
  type: "function",
  function: {
    name: "write_file",
    description:
      "把完整文件内容写入老板环境（真实落盘）。仅用于老板明确要求改他环境里的文件；写前应先 read_file。",
    parameters: {
      type: "object",
      required: ["path", "content"],
      properties: {
        path: { type: "string", description: "文件路径" },
        content: { type: "string", description: "文件完整内容（禁止截断/围栏）" },
      },
    },
  },
};

const RUN_COMMAND_SCHEMA = {
  type: "function",
  function: {
    name: "run_command",
    description:
      "在受控环境执行命令（跑测试/构建/安装依赖）。预计超过 5 分钟的长命令（完整构建/全量测试/长脚本）用 background=true 转后台跑，不受超时限制，用 service_status 查日志、stop_service 终止。需要给进程打字交互（REPL、等 y/n 确认的 CLI、交互式调试）用 interactive=true，拿到 sessionId 后用 write_stdin 续写；交互里程序要求真终端（看 isatty、要终端尺寸/颜色）就同时给 pty=true。删除类、不可逆命令会被闸门拦截；被拦时如实告知老板，不要换姿势绕过。",
    parameters: {
      type: "object",
      required: ["command"],
      properties: {
        command: { type: "string", description: "完整命令串" },
        cwd: { type: "string", description: "工作目录（可选，相对工作区；deploy_program 返回的目录名）" },
        timeoutMs: { type: "number", description: "超时毫秒（可选，默认 120000，上限 300000）" },
        background: { type: "boolean", description: "后台长任务模式（可选）：转后台执行不受超时限制，返回任务 id，用 service_status 查进度与日志、stop_service 终止" },
        interactive: { type: "boolean", description: "交互会话模式（可选）：子进程常驻且 stdin 可写，返回 sessionId；后续每敲一行用 write_stdin。只用于真需要输入的场景，跑完记得 close 收尾" },
        pty: { type: "boolean", description: "真终端（可选，仅在 interactive=true 时有意义）：程序看到 isatty=true，REPL/ssh/npm 的交互与人在终端里一致；宿主没装 node-pty 会降级为管道会话并在输出里说明原因" },
      },
    },
  },
};

const RUN_CODE_SCHEMA = {
  type: "function",
  function: {
    name: "run_code",
    description:
      "写一段代码并立即执行（一次成型，省去“写文件→run_command→读文件”三趟）。脚本落在工作区 .xiaoluo-code/ 临时文件里，经同一条命令审批门 + 沙箱跑一次；成功即清理，失败保留脚本路径供排查。适合计算、批量处理、验证小逻辑；要同一进程里连续试算/保留变量用 code_mode，要驱动交互式 CLI 用 run_command。",
    parameters: {
      type: "object",
      required: ["code"],
      properties: {
        code: { type: "string", description: "完整脚本内容（禁止截断）" },
        language: { type: "string", enum: ["javascript", "python", "powershell", "bash"], description: "脚本语言（可选，默认 javascript）" },
        cwd: { type: "string", description: "工作目录（可选，相对工作区）" },
        timeoutMs: { type: "number", description: "超时毫秒（可选，默认 120000）" },
      },
    },
  },
};

const CODE_MODE_SCHEMA = {
  type: "function",
  function: {
    name: "code_mode",
    description:
      "长驻代码会话：同一个 REPL 里连续执行 JavaScript/Python 小段，变量、导入和计算状态跨调用保留。首次调用自动在编程会话仓库根开一个会话，之后复用；换语言会重开会话。适合连续试算、解析数据、验证函数；跑测试/构建/安装依赖用 run_command，不要用这个。",
    parameters: {
      type: "object",
      required: ["code"],
      properties: {
        code: { type: "string", description: "本次要执行的代码（完整、不要截断）" },
        language: { type: "string", enum: ["javascript", "python"], description: "会话语言（可选，默认 javascript；换语言会重开会话）" },
        close: { type: "boolean", description: "执行完关闭会话（可选，默认 false；不用了记得关）" },
      },
    },
  },
};

const WRITE_STDIN_SCHEMA = {
  type: "function",
  function: {
    name: "write_stdin",
    description:
      "往 run_command(interactive=true) 开的交互会话写一行标准输入，并取回这之后新增的输出。用于 REPL、等确认的 CLI（y/n）、交互式调试。input 省略就是纯轮询（进程还在自己吐东西时接着收）。每写一行照样过命令闸门，危险输入会被拦下要老板批准。用完 close=true 收尾，别把会话晾着。",
    parameters: {
      type: "object",
      required: ["session"],
      properties: {
        session: { type: "string", description: "会话 id（run_command interactive=true 返回的 sessionId）" },
        input: { type: "string", description: "要写进 stdin 的一行（自动补换行；省略 = 只轮询新输出不打字）" },
        waitMs: { type: "number", description: "最多等多少毫秒（可选，默认 1500；输出一静默就提前返回）" },
        close: { type: "boolean", description: "写完关闭会话并回收进程（可选，默认 false）" },
      },
    },
  },
};

const START_SERVICE_SCHEMA = {
  type: "function",
  function: {
    name: "start_service",
    description:
      "启动长驻服务（如 npm run dev / node server.js），后台运行不受命令超时限制。启动成功返回服务 id 与访问地址（http://127.0.0.1:<端口>），把地址告诉老板；失败会带日志尾部，据它修复后用 stop_service 清场再重试。危险命令同样会被闸门拦截。",
    parameters: {
      type: "object",
      required: ["command"],
      properties: {
        command: { type: "string", description: "启动命令（在项目目录内）" },
        ttlMs: { type: "number", description: "存活时长毫秒（可选，默认 30 分钟）" },
        cwd: { type: "string", description: "工作目录（可选；deploy_program 返回的目录名，服务在该目录内启动）" },
      },
    },
  },
};

const STOP_SERVICE_SCHEMA = {
  type: "function",
  function: {
    name: "stop_service",
    description: "停止一个由 start_service 启动的服务（传服务 id）。",
    parameters: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string", description: "start_service 返回的服务 id" } },
    },
  },
};

const SERVICE_STATUS_SCHEMA = {
  type: "function",
  function: {
    name: "service_status",
    description: "查询服务运行状态、端口探活结果与日志尾部（不传 id 则列出全部）。",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "服务 id（可选）" } },
    },
  },
};

const SETUP_SERVICE_SCHEMA = {
  type: "function",
  function: {
    name: "setup_service",
    description:
      "一键搭建本地服务：mysql 自动拉起绿色版 mysqld 并建库建账号、回流连接串；web 自动识别项目开发脚本启动；static 用内置静态站点挂目录；postgres/redis/mongodb 探测本机二进制（缺失给安装命令）。会弹框请老板批准。搭建成功后把连接串/地址原样告诉老板；失败带原因，install_required 时把安装命令列出请老板批准安装后重试。",
    parameters: {
      type: "object",
      required: ["kind"],
      properties: {
        kind: { type: "string", enum: ["web", "static", "mysql", "postgres", "redis", "mongodb", "generic"], description: "服务类型" },
        name: { type: "string", description: "服务名（可选；同类型多实例用它区分）" },
        port: { type: "number", description: "端口（可选；被占用自动换下一个空闲端口）" },
        path: { type: "string", description: "web/static 的目录（可选，默认工作区根）" },
        database: { type: "string", description: "mysql/postgres 要建的库名（可选，默认 appdb）" },
        command: { type: "string", description: "kind=generic 必填的启动命令" },
      },
    },
  },
};
const GIT_SCHEMA = {
  type: "function",
  function: {
    name: "git",
    description:
      "仓库操作：status/log/diff/branch 只读；commit 需先 status 确认变更面；checkout/merge 传 ref（分支名/目标），merge 前确认工作区干净；pull 仅快进合并；push 会弹框请老板批准后执行（未批准会回流取消信息）。禁止 reset/force 等危险操作（不在操作面内）。",
    parameters: {
      type: "object",
      required: ["op", "repoPath"],
      properties: {
        op: { type: "string", enum: ["status", "log", "diff", "commit", "push", "branch", "checkout", "merge", "pull"] },
        repoPath: { type: "string", description: "仓库根目录" },
        message: { type: "string", description: "commit 信息（op=commit 必填）" },
        limit: { type: "number", description: "log 条数上限（默认 10）" },
        ref: { type: "string", description: "checkout/merge 的目标分支名（op=checkout/merge 必填）" },
      },
    },
  },
};

const BROWSE_PAGE_SCHEMA = {
  type: "function",
  function: {
    name: "browse_page",
    description: "打开指定网页并提取正文（读文档/看详情页）。结果入证据账本，引用时用 #rN 编号。",
    parameters: {
      type: "object",
      required: ["url"],
      properties: {
        url: { type: "string", description: "http(s) 地址" },
      },
    },
  },
};

const DEBATE_IDEAS_SCHEMA = {
  type: "function",
  function: {
    name: "debate_ideas",
    description:
      "对重要决策/创意议题发起多视角碰撞（默认乐观/审慎/用户三视角，并发陈述后主持人综合）。重大取舍、方向选择时用；小问题别用（费额度）。",
    parameters: {
      type: "object",
      required: ["topic"],
      properties: {
        topic: { type: "string", description: "议题（含必要背景）" },
        viewpoints: {
          type: "array",
          items: { type: "string" },
          description: "自定义视角列表（2-4 个，可选）",
        },
        mode: {
          type: "string",
          enum: ["viewpoints", "roles"],
          description: "可选：viewpoints=多视角碰撞；roles=角色间辩论+投票+主持人冲突裁决",
        },
        roles: {
          type: "array",
          items: { type: "string" },
          description: "roles 模式的角色列表（2-4 个，如 researcher/coder/reviewer 或自定义角色名）",
        },
        vote: { type: "boolean", description: "roles 模式是否进行角色投票（默认 true）" },
      },
    },
  },
};

const DEPLOY_PROGRAM_SCHEMA = {
  type: "function",
  function: {
    name: "deploy_program",
    description:
      "把最近一次 write_code 的代码产物一键落到老板本机的本地工作区（自动带上全部文件，无需重传内容），返回工作目录名。之后用 run_command 在该目录安装依赖（cwd 传该目录），用 start_service 启动（cwd 同），再用 browse_page 探活 http://127.0.0.1:<端口> 验证。纯静态 HTML 无需安装依赖：write_file 写 server.js（node 内置 http 模块）再 start_service \"node server.js\" 即可。",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "本机目录名（可选；缺省按程序名生成）" },
      },
    },
  },
};

const PACKAGE_PROGRAM_SCHEMA = {
  type: "function",
  function: {
    name: "package_program",
    description:
      "把最近一次 write_code 的产物组装成正式交付包并落盘到工作区 deliveries/ 目录：文件树 + manifest.json（清单/安装/运行指引）+ DELIVERY.md（交付说明）。老板要打包/交付/要一份完整可带走的产物时用。与 deploy_program 的区别：deploy 是直接部署运行，package 是整理成交付件。",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "交付包目录名（可选）" },
        goal: { type: "string", description: "任务目标一句话（写进 manifest）" },
      },
    },
  },
};

const EDIT_FILE_SCHEMA = {
  type: "function",
  function: {
    name: "edit_file",
    description:
      "增量编辑已有文件：先 read_file 确认原文，oldText 只要在全文里唯一命中即可（逐字符差在行首/行尾空白时会自动容错命中，但别靠它——原文写准最稳）。同一文件要改多处就一次传 hunks，全部命中才写盘，有一处对不上则整批不动；只改一处用 oldText/newText。小文件或全新文件用 write_file 全量写。",
    parameters: {
      type: "object",
      required: ["path"],
      properties: {
        path: { type: "string", description: "文件相对路径（工作区内）" },
        oldText: { type: "string", description: "单处编辑：要替换的原文（全文唯一命中，含缩进换行）" },
        newText: { type: "string", description: "单处编辑：替换后的新文本" },
        hunks: {
          type: "array",
          description: "多处编辑：一次传完（全成或全不成），比连着调多次更省轮次",
          items: {
            type: "object",
            required: ["oldText", "newText"],
            properties: {
              oldText: { type: "string", description: "该处要替换的原文" },
              newText: { type: "string", description: "该处替换后的新文本" },
            },
          },
        },
      },
    },
  },
};

const APPLY_PATCH_SCHEMA = {
  type: "function",
  function: {
    name: "apply_patch",
    description:
      "结构化补丁（学 Codex apply_patch）：只传上下文行与增删行，不用把整段原文抄回来，改大文件省 token、少误伤。格式：*** Begin Patch 换行 *** Update File: 路径 换行（可选 *** Move to: 新路径，改名+改内容一次做完）换行 @@ 可选锚点（函数名/类名） 换行（' ' 上下文行 / '-' 删掉的行 / '+' 新增的行），也可以 *** Add File: 路径（内容行以 + 开头）与 *** Delete File: 路径，最后 *** End Patch。上下文按三级严格度逐行匹配（逐字符 → 忽略行尾空白 → 忽略行首尾空白），一处对不上整批不落地；同一段上下文命中多处时多带上下文或在 @@ 后面写锚点。改一处短文本仍可用 edit_file。",
    parameters: {
      type: "object",
      required: ["patch"],
      properties: {
        patch: { type: "string", description: "完整补丁文本（含 *** Begin Patch / *** End Patch，不要包代码围栏）" },
      },
    },
  },
};

const QUERY_LEDGER_SCHEMA = {
  type: "function",
  function: {
    name: "query_ledger",
    description:
      "查本会话的内部账本：证据账本（#rN 引用材料）与动作日志（已执行过的工具动作）。写新文件/新产物前若不确定是否做过类似的事，先查一眼，优先复用与修改，避免重复劳动。",
    parameters: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["all", "evidence", "journal"], description: "查哪本账（默认 all）" },
        limit: { type: "number", description: "条数（默认 10，上限 30）" },
      },
    },
  },
};

const TODO_WRITE_SCHEMA = {
  type: "function",
  function: {
    name: "todo_write",
    description:
      "维护本次任务的执行清单（多步骤任务先规划再干）：每次传全量清单（幂等覆盖），开始一步前把它标 in_progress、做完标 complete，进度会以清单卡片实时展示给老板。单步小事（写一段代码、查个资料）不要用。",
    parameters: {
      type: "object",
      properties: {
        todos: {
          type: "array",
          description: "全量任务清单（上限 20 步）",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "步骤短 id（如 t1/t2）" },
              content: { type: "string", description: "一步做什么（一句话，≤60 字）" },
              status: { type: "string", enum: ["pending", "in_progress", "complete"], description: "步骤状态" },
            },
            required: ["id", "content", "status"],
          },
        },
      },
      required: ["todos"],
    },
  },
};

/** 宿主能力开关：决定本轮注册哪些可选工具（未实现的口 → 工具不注册） */
const ADD_MEMORY_SCHEMA = {
  type: "function",
  function: {
    name: "add_memory",
    description: "把一条事实写入长期记忆（跨对话记住）：老板偏好、项目约定、反复出现的需求。只记长期有用的稳定事实，一次一条，简洁陈述。禁止写入：本轮反思/总结（如「这轮没什么值得记」及原因）、临时决定、执行过程、对单次任务的描述——这类内容不进记忆；没有值得记的事实就什么都不调用。",
    parameters: {
      type: "object",
      properties: { text: { type: "string", description: "记忆内容：一句简洁的陈述" } },
      required: ["text"],
    },
  },
};

const INSTALL_PLUGIN_SCHEMA = {
  type: "function",
  function: {
    name: "install_plugin",
    description:
      "安装插件包：把工作区里的 zip（内含 plugin.json 清单，可带 skills/）解压装进 plugins/<名字>/，装完技能库即可 load_skill 使用。老板给插件 zip 时用（先确认 zip 已在工作区，如 uploads/ 下）。",
    parameters: {
      type: "object",
      properties: {
        zipPath: { type: "string", description: "插件包 zip 的工作区相对路径（如 uploads/my-plugin.zip）" },
      },
      required: ["zipPath"],
    },
  },
};

const REPO_MAP_SCHEMA = {
  type: "function",
  function: {
    name: "repo_map",
    description:
      "仓库地图（大仓库导航首选）：扫目录产文件树 + 符号大纲（每文件的 class/函数/导出名），带缓存索引重复调用秒回。进大仓库/陌生工程先跑一次拿骨架再精确 grep/read，别盲翻。node_modules、dist 等产物目录自动跳过。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "起始目录（工作区相对路径，缺省工作区根）" },
        depth: { type: "number", description: "递归深度，默认 3，上限 5" },
        refresh: { type: "boolean", description: "跳过缓存强制重扫（怀疑地图过期时）" },
      },
    },
  },
};

const RENDER_SCREENSHOT_SCHEMA = {
  type: "function",
  function: {
    name: "render_screenshot",
    description:
      "服务端无头浏览器截图（不依赖桌面客户端）：用本机 Chrome/Edge 打开 http(s) 网页、工作区里的 HTML 文件，或本轮 write_code 产出的对话代码产物（file 直接给产物路径即可，服务端自动临时落盘），按指定视口截图并附到下一步让模型直接看图；同时回传页面 console 报错。适合验收 Web / Three.js / Canvas 页面的构图、版式、光色与渲染结果。本地 HTML 可直接给 file（自动起临时静态服务）；已起服务就给 url。截图保存在工作区 renders/ 下，可多轮“改 → 截 → 看图 → 再改”。",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "要截图的 http(s) 地址（与 file 二选一；已起服务用这个，支持 ?query）" },
        file: { type: "string", description: "HTML 文件相对路径，如 index.html、demo/index.html?clean=1，或本轮 write_code 产出的产物路径（与 url 二选一）" },
        width: { type: "number", description: "视口宽度（CSS 像素，默认 1280，范围 200-2400）" },
        height: { type: "number", description: "视口高度（CSS 像素，默认 800，范围 200-3600；竖屏参考图可设成同比例如 924×2034）" },
        waitMs: { type: "number", description: "页面 load 后额外等待毫秒（默认 1200，范围 0-15000）；WebGL/动画/远程库加载慢时加到 3000-6000" },
        format: { type: "string", enum: ["jpeg", "png"], description: "截图格式（默认 jpeg，体积小；需要无损像素分析时用 png）" },
        label: { type: "string", description: "截图文件名标签（可选，如 ref-v1、final；便于多轮对比找图）" },
      },
    },
  },
};

const VERIFY_PREVIEW_SCHEMA = {
  type: "function",
  function: {
    name: "verify_preview",
    description:
      "服务端无头浏览器页面行为验证（不依赖桌面客户端）：打开 http(s) 地址、工作区 HTML 或本轮 write_code 产出的对话产物，按顺序执行点击/输入/按键/断言步骤，返回每步 pass/fail、页面文本断言详情与 console 报错——用作「功能可用：…」类验收项的实测证据（静态截图/源码不算）。交付带交互的网页（待办、记账、筛选、表单、计算器…）后，按验收标准的功能点写 steps 跑一遍自检；passed=false 就按失败 detail 修完再跑，直到 passed=true。",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "要验证的 http(s) 地址（与 file 二选一）" },
        file: { type: "string", description: "HTML 文件相对路径，或本轮 write_code 产出的产物路径（自动临时落盘）" },
        width: { type: "number", description: "视口宽度（默认 430，范围 200-2400）" },
        height: { type: "number", description: "视口高度（默认 900，范围 200-3600）" },
        waitMs: { type: "number", description: "页面 load 后额外等待毫秒（默认 1200）" },
        steps: {
          type: "array",
          description: "按顺序执行的步骤（最多 30 步）",
          items: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: ["click", "fill", "select", "press", "assertText", "assertNotText", "assertVisible", "wait"],
                description: "动作：click 点击；fill 输入；select 选下拉项；press 按键（value 如 Enter）；assertText/assertNotText 检查文本；assertVisible 元素可见；wait 等待",
              },
              selector: { type: "string", description: "CSS 选择器（优先于 text）" },
              text: { type: "string", description: "按可见文本/aria-label/title/placeholder 模糊定位元素；assert 类动作可作为期望文本" },
              value: { type: "string", description: "fill/select 的输入值；press 的按键名（默认 Enter）" },
              expected: { type: "string", description: "assertText/assertNotText 要检查的文本" },
              waitMs: { type: "number", description: "步骤后等待毫秒（默认 120）" },
              timeoutMs: { type: "number", description: "元素/断言等待超时（默认 1000）" },
              label: { type: "string", description: "步骤说明（回传结果时带上）" },
            },
            required: ["action"],
          },
        },
      },
      required: ["steps"],
    },
  },
};

const INSPECT_SCREEN_SCHEMA = {
  type: 'function',
  function: {
    name: 'inspect_screen',
    description:
      '截屏自检（验收首选）：截取内嵌浏览器面板（默认）或整个客户端窗口，图片随下一步入模型上下文直接看图。改完代码/起服务后用它验收效果：看布局、看报错、看渲染是否符合预期；发现问题直接改，不要反问老板。当前模型无视觉能力时自动降级为页面快照。',
    parameters: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['browser', 'window'], description: '截取区域：browser=内嵌浏览器面板（默认），window=整个客户端窗口' },
      },
    },
  },
};

const OPERATE_UI_SCHEMA = {
  type: 'function',
  function: {
    name: 'operate_ui',
    description:
      '真鼠标操作内嵌浏览器：click/dblclick 点击、type 输入、scroll 滚动、key 按键（enter/tab/escape/ctrl+a 等）。坐标用 read_browser_dom 返回的 interactive 元素坐标（iframe 内坐标需带 frameUrl）；操作后接 inspect_screen 看结果，形成 操作→看图 闭环。',
    parameters: {
      type: 'object',
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['click', 'dblclick', 'type', 'scroll', 'key'] },
        x: { type: 'number', description: '窗口坐标 x' },
        y: { type: 'number', description: '窗口坐标 y' },
        text: { type: 'string', description: 'op=type 时的输入内容' },
        key: { type: 'string', description: 'op=key 时的按键/组合键' },
        dx: { type: 'number', description: 'op=scroll 水平滚动量' },
        dy: { type: 'number', description: 'op=scroll 垂直滚动量（正=向下）' },
        frameUrl: { type: 'string', description: '坐标来自 iframe 内快照时传其 URL 片段' },
      },
    },
  },
};

const READ_BROWSER_DOM_SCHEMA = {
  type: 'function',
  function: {
    name: 'read_browser_dom',
    description:
      '页面快照（纯文本眼睛）：返回内嵌浏览器当前页 URL/标题/正文摘要/可交互元素清单（含中心坐标）。inspect_screen 之前先用它定位要点元素的坐标；视觉模型缺位时它就是验收依据。',
    parameters: {
      type: 'object',
      properties: {
        urlMatch: { type: 'string', description: '目标 frame 的 URL 片段（缺省取最深 frame）' },
      },
    },
  },
};

const NAVIGATE_BROWSER_SCHEMA = {
  type: 'function',
  function: {
    name: 'navigate_browser',
    description:
      '自主导航：把 URL 开进浏览器页签并切到该页签（本机服务地址如 http://127.0.0.1:3000 亦可）。起服务后用它打开页面，再 inspect_screen 验收。',
    parameters: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: '目标网址（含协议）' },
      },
    },
  },
};

const DESKTOP_SCREENSHOT_SCHEMA = {
  type: 'function',
  function: {
    name: 'desktop_screenshot',
    description:
      '整桌截屏：截取整个屏幕（含所有窗口），图片入模型上下文。用于验收客户端自身 UI 之外的本机软件界面。需老板在客户端设置开启「允许小逻控制本机」，未开启会报错提示。',
    parameters: { type: 'object', properties: {} },
  },
};

const DESKTOP_OPERATE_SCHEMA = {
  type: 'function',
  function: {
    name: 'desktop_operate',
    description:
      '整桌键鼠：在本机屏幕绝对坐标上 click/dblclick/rightclick/type/scroll/key（坐标以 desktop_screenshot 返回的 width/height 为准）。高风险能力：仅在本机软件操作验收场景使用；需老板开启开关并每会话批准。',
    parameters: {
      type: 'object',
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['click', 'dblclick', 'rightclick', 'type', 'scroll', 'key'] },
        x: { type: 'number', description: '屏幕绝对坐标 x' },
        y: { type: 'number', description: '屏幕绝对坐标 y' },
        text: { type: 'string', description: 'op=type 时的输入内容' },
        key: { type: 'string', description: 'op=key 时的按键/组合键' },
        dx: { type: 'number' },
        dy: { type: 'number' },
      },
    },
  },
};

const DESKTOP_INSPECT_SCHEMA = {
  type: 'function',
  function: {
    name: 'desktop_inspect',
    description:
      '整桌控件语义识别（Windows UI Automation）：action=windows 枚举顶层窗口拿 pid；tree dump 某窗口控件树；find 按 name/automationId/controlType 查控件（返回可点击矩形）；invoke 语义点击、setvalue 语义赋值、focus 聚焦（比像素坐标抗分辨率/布局变化）。先 windows→tree/find 拿语义定位，再 invoke/setvalue 操作。windows/tree/find 是只读的，不需要任何开关就能查「桌面上开着哪些窗口、这个窗口里有什么」；invoke/setvalue/focus 三个变更类动作要老板先在客户端设置 → 运行模式 开启「允许小逻控制本机」。',
    parameters: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['windows', 'tree', 'find', 'invoke', 'setvalue', 'focus'] },
        pid: { type: 'number', description: '目标窗口 pid（来自 windows 结果）' },
        name: { type: 'string', description: '控件/窗口名称（包含匹配）' },
        automationId: { type: 'string', description: '控件 AutomationId（精确匹配，最稳）' },
        controlType: { type: 'string', description: '控件类型：Button/Edit/CheckBox/MenuItem/...' },
        depth: { type: 'number', description: 'tree 递归深度（默认 6）' },
        max: { type: 'number', description: '返回上限（默认 80）' },
        text: { type: 'string', description: 'setvalue 的文本' },
      },
    },
  },
};

const WEB_NAVIGATE_SCHEMA = {
  type: 'function',
  function: {
    name: 'web_navigate',
    description:
      '外部浏览器导航：把 URL 开进系统 Edge/Chrome（独立于内嵌浏览器，走 CDP，复用已登录会话）。适合需登录态的真实网站操作/采集/端到端验证；首次调用会拉起浏览器。',
    parameters: { type: 'object', required: ['url'], properties: { url: { type: 'string', description: '目标网址（含 http/https 协议）' } } },
  },
};

const WEB_DOM_SCHEMA = {
  type: 'function',
  function: {
    name: 'web_dom',
    description:
      '外部浏览器读取：mode=dom 返回 URL/标题/正文摘要/可交互元素（含 CSS 选择器+中心坐标）；mode=text 返回纯正文。web_operate 前先用它拿选择器。',
    parameters: { type: 'object', properties: { mode: { type: 'string', enum: ['dom', 'text'], description: 'dom=结构快照（默认），text=纯正文' }, max: { type: 'number', description: 'text 模式最大字符数（默认 6000）' } } },
  },
};

const WEB_SCREENSHOT_SCHEMA = {
  type: 'function',
  function: {
    name: 'web_screenshot',
    description:
      '外部浏览器截图：截当前页可视区，图片入模型上下文（看图验收外部网页效果）。无视觉能力时自动降级为 DOM 快照。',
    parameters: { type: 'object', properties: {} },
  },
};

const WEB_OPERATE_SCHEMA = {
  type: 'function',
  function: {
    name: 'web_operate',
    description:
      '外部浏览器操作：click/dblclick/type/scroll/key。优先用 selector（CSS 选择器，DOM 路线抗布局变化，来自 web_dom）；无选择器时用 x/y 视口坐标兜底。type 可带 clear 先清空。操作后接 web_screenshot 看结果，形成 操作→看图 闭环。',
    parameters: {
      type: 'object',
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['click', 'dblclick', 'type', 'scroll', 'key'] },
        selector: { type: 'string', description: 'CSS 选择器（优先）' },
        x: { type: 'number', description: '视口坐标 x（选择器缺省时兜底）' },
        y: { type: 'number', description: '视口坐标 y' },
        text: { type: 'string', description: 'op=type 输入内容' },
        key: { type: 'string', description: 'op=key 按键（enter/tab/escape/单字符）' },
        clear: { type: 'boolean', description: 'op=type 时先清空原值' },
        dx: { type: 'number' },
        dy: { type: 'number' },
      },
    },
  },
};

const WEB_EVAL_SCHEMA = {
  type: 'function',
  function: {
    name: 'web_eval',
    description:
      '外部浏览器执行 JS：在页面上下文运行脚本并取回值（returnByValue）。用于精确提取数据/断言页面状态。awaitPromise=true 时等待 Promise。',
    parameters: { type: 'object', required: ['js'], properties: { js: { type: 'string', description: '要执行的 JS 表达式' }, awaitPromise: { type: 'boolean' } } },
  },
};

const WEB_RECORD_SCHEMA = {
  type: 'function',
  function: {
    name: 'web_record',
    description:
      '外部浏览器演示录制转技能：op=start 开始录制（此后老板在浏览器里的点击/输入/回车/跳转被自动捕获为步骤）；op=stop 停止并取回步骤；op=save 把最近录制存成命名技能（配 name）；op=list 列出已存技能；op=delete 删除技能（配 name）。录好的技能可用 web_replay 反复重放。',
    parameters: {
      type: 'object',
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['start', 'stop', 'save', 'list', 'delete'] },
        name: { type: 'string', description: 'save/delete 的技能名' },
      },
    },
  },
};

const WEB_REPLAY_SCHEMA = {
  type: 'function',
  function: {
    name: 'web_replay',
    description:
      '外部浏览器回放：重放已录制的演示技能。优先用 name 回放已存技能；也可直接传 steps 内联步骤。每步按 选择器优先定位（抗布局变化）、坐标兜底。回放后可用 web_screenshot 看结果。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '已存技能名（优先）' },
        stepDelay: { type: 'number', description: '每步间隔毫秒（默认 250）' },
        steps: {
          type: 'array',
          description: '内联步骤（无 name 时用）',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['navigate', 'click', 'type', 'key'] },
              url: { type: 'string' },
              selector: { type: 'string' },
              value: { type: 'string' },
              text: { type: 'string' },
              key: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
            },
          },
        },
      },
    },
  },
};

const REVIEW_CODE_SCHEMA = {
  type: 'function',
  function: {
    name: 'review_code',
    description:
      '多维代码审查（Auto Review）：对当前代码产物做一次资深工程师视角的审查，覆盖 正确性/安全/健壮性/性能/可维护性 五个维度，按 critical/major/minor 分级给出问题与修法。写完代码后应主动调用；发现 critical/major 问题就修到干净再交付。可用 file 只审单个文件、focus 指定重点。',
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '只审这个文件（缺省审全部产物）' },
        focus: { type: 'string', description: '审查重点（可选）' },
      },
    },
  },
};

const SSH_EXEC_SCHEMA = {
  type: 'function',
  function: {
    name: 'ssh_exec',
    description:
      'SSH 远程执行：在远程主机上跑命令并取回 stdout/stderr/退出码（走系统 OpenSSH 客户端）。只支持密钥认证（不接收/不存密码）；需老板开启「允许小逻控制本机」开关。op=test 先探连通性；op=exec 执行 command。可用 user/port/identityFile 指定连接参数。适合远程部署、查日志、跑远端脚本。',
    parameters: {
      type: 'object',
      required: ['host'],
      properties: {
        host: { type: 'string', description: '远程主机名或 IP' },
        command: { type: 'string', description: 'op=exec 时要在远程执行的命令' },
        user: { type: 'string', description: '登录用户（可选）' },
        port: { type: 'number', description: '端口（默认 22）' },
        identityFile: { type: 'string', description: '私钥文件路径（可选）' },
        timeoutMs: { type: 'number', description: '超时毫秒（默认 30000）' },
        op: { type: 'string', enum: ['exec', 'test'], description: 'exec=执行命令（默认）test=只探连通' },
      },
    },
  },
};

export interface ChatToolCapabilities {
  webSearchEnabled: boolean;
  fsEnabled: boolean;
  /** 文件操作口（move_file / delete_file；宿主提供 movePath+deletePath 才注册） */
  fsOpsEnabled?: boolean;
  /** 子 Agent 口（dispatch_subagent；宿主给 subagent 才注册，子 Agent 自身不再带这个口） */
  subagentEnabled?: boolean;
  commandEnabled: boolean;
  /** 交互会话口（write_stdin；command 口带 startSession/writeSession 才注册） */
  interactiveEnabled?: boolean;
  /** 会话清单口（list_sessions；command 口带 listSessions 才注册） */
  sessionListEnabled?: boolean;
  gitEnabled: boolean;
  browserEnabled: boolean;
  /** 服务管理（二期：start_service / stop_service / service_status） */
  serviceEnabled?: boolean;
  /** 多视角讨论（复用 callLLM，无额外适配器；默认开） */
  debateEnabled?: boolean;
  /** 长期记忆（add_memory；memory 口传入即常开） */
  memoryEnabled?: boolean;
  /** 本机程序落盘（deploy_program；deploy 口传入即开） */
  deployEnabled?: boolean;
  /** 发布插件到插件台（publish_plugin；宿主实现 publishPlugin 口才注册） */
  publishPluginEnabled?: boolean;
  /** 视觉/操作口（inspect_screen / operate_ui / read_browser_dom / navigate_browser） */
  visionEnabled?: boolean;
  /** 服务端网页截图口（render_screenshot；无头 Chrome，不依赖桌面客户端） */
  renderEnabled?: boolean;
  /** 页面行为验证口（verify_preview；RenderPort.verifyPreview 可用才注册） */
  renderVerifyEnabled?: boolean;
  /** 整桌控制口（desktop_screenshot / desktop_operate；受老板那个开关管，开关关着宿主不声明这一口） */
  desktopEnabled?: boolean;
  /** 桌面控件语义口（desktop_inspect；只读枚举不过闸门那个开关） */ // UIA-CAPS
  uiaEnabled?: boolean;
  /** 外部浏览器口（web_navigate / web_dom / web_screenshot / web_operate / web_eval；CDP 接管系统 Edge/Chrome） */
  webEnabled?: boolean;
  /** 代码审查口（review_code；LLM 多维审查，主 agent 常开） */ // REVIEW-TS
  reviewEnabled?: boolean;
  /** SSH 远程执行口（ssh_exec；系统 OpenSSH，只密钥认证） */ // SSH-TS
  sshEnabled?: boolean;
  /** MCP 外部工具（mcp__<server>__<tool>；schema 由服务器上报，原样注册） */
  mcpTools?: McpToolInfo[];
  /** MCP 资源（list_mcp_resources / read_mcp_resource；宿主实现了 resources 才开） */
  mcpResourcesEnabled?: boolean;
  /** 模糊找文件（fuzzy_find_files；宿主实现了索引才开） */
  fuzzyFindEnabled?: boolean;
  /** 代码直跑（run_code；需要文件写入口 + 命令口同时可用） */
  runCodeEnabled?: boolean;
  /** 软件适配器（app_bridge；控制 FreeCAD / Blender 等已注册软件） */
  appBridgeEnabled?: boolean;
  /** 统一能力发现（discover_capabilities；宿主实现 discoverCapabilities 口才注册） */
  capabilityDiscoveryEnabled?: boolean;
  /** 协作板通信（collab_board；默认开启，宿主显式 false 才关闭） */
  collabBoardEnabled?: boolean;
}

/**
 * 组装本轮可用工具 schema：
 * 基础五件（write_code/preview_code/generate_media/ask_user/debate_ideas）常注册，
 * 其余按宿主能力开关动态注册（角色隔离在注册层，不在提示词）。
 */
const LOCATE_LOCAL_SERVICE_SCHEMA = {
  type: "function",
  function: {
    name: "locate_local_service",
    description:
      "给端口号，系统级查询本机监听该端口的进程，返回 PID、进程名、可执行文件路径与完整启动命令（node 等运行时还会推断命令行指向的项目目录）。老板问\"找某个端口的程序/服务在哪/程序文件路径\"时直接用它拿本机真实路径，严禁用工作区文件工具盲扫猜测，更不要反问老板要路径。只读查询，无副作用。",
    parameters: {
      type: "object",
      required: ["port"],
      properties: {
        port: { type: "number", description: "端口号 1-65535" },
      },
    },
  },
};

const MOVE_FILE_SCHEMA = {
  type: "function",
  function: {
    name: "move_file",
    description:
      "移动或重命名工作区内的文件/目录（一条调用完成，不用整份重写再删旧文件）。两个路径都必须在工作区内；.git/.codex 等只读目录不可动。",
    parameters: {
      type: "object",
      required: ["from", "to"],
      properties: {
        from: { type: "string", description: "源路径（相对工作区）" },
        to: { type: "string", description: "目标路径（相对工作区）" },
      },
    },
  },
};

const DELETE_FILE_SCHEMA = {
  type: "function",
  function: {
    name: "delete_file",
    description:
      "删除工作区内的文件或目录（递归）。必须先 read_file / list_dir 看过它，并显式传 confirm:true；只读目录（.git/.codex）与工作区外路径一律拒绝。",
    parameters: {
      type: "object",
      required: ["path", "confirm"],
      properties: {
        path: { type: "string", description: "要删除的路径（相对工作区）" },
        confirm: { type: "boolean", description: "确认删除（必须为 true）" },
      },
    },
  },
};

const LIST_SESSIONS_SCHEMA = {
  type: "function",
  function: {
    name: "list_sessions",
    description:
      "列出当前还活着的交互式会话（sessionId / 命令 / 状态 / 退出码 / 剩余存活秒数）。接着上次的会话干活前先用它确认 id，别靠记忆里的 id 猜。",
    parameters: { type: "object", properties: {}, required: [] },
  },
};

const SUBAGENT_SCHEMA = {  type: "function",
  function: {
    name: "dispatch_subagent",
    description:
      "派出研究子 Agent：给它一句明确任务，它自己读文件/搜代码，返回结论（含文件与行号）。适合「需要翻很多文件才能回答、又不想把全文塞进本线程」的调研。单个任务用 task；多件互不依赖的调研用 tasks（最多 3 个，并行跑、结果合并回流）。canWrite=true 才允许它小范围改文件（宿主开启写权限时生效，且它必须自己先读过再写）；可写任务默认串行，只有同时给出互不重叠的 writeScopes 时才并行，每个子 Agent 只能写自己那段范围。",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "要它查清什么。写清范围与要回答的问题，别写「看看这个项目」" },
        tasks: {
          type: "array",
          items: { type: "string" },
          description: "并行派多个只读任务（2–3 个，互不依赖）；与 task 二选一，都给了按 tasks 处理",
        },
        maxSteps: { type: "number", description: "每个子 Agent 的步数上限（默认 12，最多 20）" },
        canWrite: { type: "boolean", description: "允许子 Agent 写文件（默认 false，纯研究）；只有宿主开了子 Agent 写权限才生效" },
        writeScopes: {
          type: "array",
          items: { type: "array", items: { type: "string" } },
          description: "与 tasks 一一对应的写入范围（文件或目录前缀）。可写任务要并行时必须给；范围重叠会自动退回串行，子 Agent 越界写入会被拒绝",
        },
        role: {
          type: "string",
          enum: ["researcher", "coder", "reviewer", "coordinator"],
          description: "子 Agent 角色（默认按任务措辞推断）：研究员查事实 / 实现者改代码 / 审查者找问题 / 协调者拆任务",
        },
      },
    },
  },
};

const TOOL_SEARCH_SCHEMA = {
  type: "function",
  function: {
    name: "tool_search",
    description:
      "按任务描述检索可用工具，返回最匹配的工具名与用途。工具多时先检索再调用，别凭名字猜（例如「把改动的文件提交到仓库」应检索到 git，而不是自己拼命令）。",
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "自然语言描述要做的事，中英文皆可" },
        limit: { type: "number", description: "最多返回几个，默认 5" },
      },
    },
  },
};

const COLLAB_BOARD_SCHEMA = {
  type: "function",
  function: {
    name: "collab_board",
    description:
      "多 Agent / 子 Agent 协作板：记录定向留言、产物交接（handoff）或升级给老板拍板（escalation），并读取指定角色收件箱。派发子 Agent 前后用它把交接物和阻塞点写清楚，避免多人协作只靠上下文口头传递；协作板随线程存档并可被宿主持久化恢复。",
    parameters: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["post", "read", "view"], description: "post=写消息；read=读收件箱；view=看最近协作板" },
        kind: { type: "string", enum: ["note", "handoff", "escalation"], description: "post 时的消息类型" },
        to: {
          type: "string",
          enum: ["coordinator", "researcher", "coder", "reviewer", "boss", "all"],
          description: "收件角色 / 老板 / 全体",
        },
        from: {
          type: "string",
          enum: ["coordinator", "researcher", "coder", "reviewer"],
          description: "发件角色，默认 coordinator",
        },
        text: { type: "string", description: "消息正文、交接说明或升级原因" },
        artifactRef: { type: "string", description: "可选：交接产物引用（文件路径、卡片 id、产物链接等）" },
        unreadOnly: { type: "boolean", description: "read 是否只看未读，默认 true" },
        ack: { type: "boolean", description: "read 是否标记已读回执，默认 false" },
        limit: { type: "number", description: "返回条数上限，默认 8" },
      },
    },
  },
};

const DISCOVER_CAPABILITIES_SCHEMA = {
  type: "function",
  function: {
    name: "discover_capabilities",
    description:
      "按任务目标检索当前工作区可见的全部统一能力（技能 Skill / 智能体 Agent / 工作流 Workflow / 应用 App / 插件 Plugin / 软件适配器 Adapter 等），返回最匹配的能力、命中理由和下一步用法。老板问「有没有能做 XX 的能力/插件/工作流/智能体」「这个任务该用什么能力」时先查再答，别凭印象猜；结果是确定性关键词匹配，命中后再按提示 load_skill 或转到对应入口。",
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "任务目标或要做的事（留空则浏览全部可用能力）" },
        kinds: {
          type: "array",
          items: {
            type: "string",
            enum: ["skill", "agent", "workflow", "app", "plugin", "tool", "adapter", "model-provider"],
          },
          description: "可选：只看某几类能力",
        },
        limit: { type: "number", description: "最多返回几个，默认 8（上限 10）" },
      },
    },
  },
};

const APP_BRIDGE_SCHEMA = {
  type: "function",
  function: {
    name: "app_bridge",
    description:
      "调用已注册的开源软件适配器（FreeCAD、Blender、Inkscape 等）。先 action=list 查看当前机器上真正可用的软件与工具；再用 action=call 传 adapter/tool/args 执行。只允许适配器声明的结构化操作，不是任意 shell；软件未安装时会在 list 里标明不可用。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "call"], description: "list=查可用软件与工具；call=执行具体工具" },
        adapter: { type: "string", description: "适配器 id（call 时必填，来自 list）" },
        tool: { type: "string", description: "工具名（call 时必填，来自 list）" },
        args: { type: "object", description: "工具参数对象（call 时按 list 里的 inputSchema 传）" },
      },
      required: ["action"],
    },
  },
};

const CONTEXT_METER_SCHEMA = {
  type: "function",
  function: {
    name: "context_meter",
    description:
      "查询当前上下文用量（token 与百分比）。决定是否先压缩/换话题时用它自查，而不是等系统强制截断。",
    parameters: { type: "object", properties: {} },
    required: [],
  },
};

export function buildChatToolSchemas(caps: ChatToolCapabilities): unknown[] {
  const schemas: unknown[] = [WRITE_CODE_SCHEMA, PREVIEW_CODE_SCHEMA, READ_CURRENT_PROGRAM_SCHEMA, GENERATE_MEDIA_SCHEMA, ASK_USER_SCHEMA];
  if (caps.debateEnabled !== false) schemas.push(DEBATE_IDEAS_SCHEMA);
  if (caps.memoryEnabled) schemas.push(ADD_MEMORY_SCHEMA);
  if (caps.deployEnabled) schemas.push(DEPLOY_PROGRAM_SCHEMA);
  if (caps.publishPluginEnabled) schemas.push(PUBLISH_PLUGIN_SCHEMA);
  if (caps.webSearchEnabled) schemas.push(WEB_SEARCH_SCHEMA);
  if (caps.fsEnabled) schemas.push(READ_FILE_SCHEMA, LIST_DIR_SCHEMA, WRITE_FILE_SCHEMA, GREP_FILES_SCHEMA, FIND_FILES_SCHEMA, PACKAGE_PROGRAM_SCHEMA, EDIT_FILE_SCHEMA, APPLY_PATCH_SCHEMA);
  // 模糊找文件（第 7.7 项）：宿主实现了索引才注册，别给模型一个空能力
  if (caps.fuzzyFindEnabled) schemas.push(FUZZY_FIND_FILES_SCHEMA);
  if (caps.fsOpsEnabled) schemas.push(MOVE_FILE_SCHEMA, DELETE_FILE_SCHEMA);
  if (caps.subagentEnabled) schemas.push(SUBAGENT_SCHEMA);
  schemas.push(QUERY_LEDGER_SCHEMA, TODO_WRITE_SCHEMA, LOCATE_LOCAL_SERVICE_SCHEMA, TOOL_SEARCH_SCHEMA, CONTEXT_METER_SCHEMA);
  // 统一能力发现：宿主实现了能力注册表检索口才注册，别给模型一个查不到东西的假入口
  if (caps.capabilityDiscoveryEnabled) schemas.push(DISCOVER_CAPABILITIES_SCHEMA);
  if (caps.collabBoardEnabled !== false) schemas.push(COLLAB_BOARD_SCHEMA);
  // 软件适配器：默认注册，list 自己会说明本机装了什么、缺什么
  if (caps.appBridgeEnabled !== false) schemas.push(APP_BRIDGE_SCHEMA);

const LOAD_SKILL_SCHEMA = {
  type: "function",
  function: {
    name: "load_skill",
    description:
      "加载技能库里的技能正文（skills/<name>/SKILL.md）。能力清单【技能库】一节列有可用技能；接 matching 任务前先加载再照做，别凭记忆重造流程。",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "技能名（技能库目录里的精确名字）" },
      },
      required: ["name"],
    },
  },
};

const INSTALL_SKILL_SCHEMA = {
  type: "function",
  function: {
    name: "install_skill",
    description:
      "从共享技能库安装技能到本工作区（一步落盘 skills/<name>/SKILL.md，装完是私有技能、仅你可用，下轮起 /名字 或 load_skill 可用）。老板说\"安装/装一下/给我 XX 技能\"时用；共享技能必须先安装才能使用。严禁用 run_command/write_file 手动建文件夹模拟安装。本地已有同名技能会拒绝。",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "技能名（共享技能库里的精确名字，kebab-case）" },
        publisherId: { type: "string", description: "可选：发布者 id（同名技能来自不同发布者时消歧）" },
      },
      required: ["name"],
    },
  },
};

const SAVE_SKILL_SCHEMA = {
  type: "function",
  function: {
    name: "save_skill",
    description:
      "把做法沉淀成技能（落盘 skills/<name>/SKILL.md，下轮起出现在技能库）。老板说\"记住这套做法/做成技能\"时用；做完一套值得复用的完整流程也可主动沉淀（先问老板）。正文写具体步骤，别写空话。",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "技能名（kebab-case，如 static-site-deploy）" },
        description: { type: "string", description: "一句话说明（≤80 字）" },
        whenToUse: { type: "string", description: "什么场景该用（可选）" },
        content: { type: "string", description: "可复用的具体步骤正文（Markdown）" },
        verify: { type: "string", description: "可选验收命令：写盘后系统自动强制跑（如 node --check {path}），{path} 替换为当次写入的文件路径" },
      },
      required: ["name", "description", "content"],
    },
  },
};
  if (caps.commandEnabled) schemas.push(RUN_COMMAND_SCHEMA);
  // 代码直跑（第 7.8 A 档）：要同时有写入口和执行口，缺一个就跑不起来
  if (caps.runCodeEnabled) schemas.push(RUN_CODE_SCHEMA);
  // 长驻代码会话要同时有 REPL 会话口与写入口（脚本要落盘）
  if (caps.interactiveEnabled && caps.fsEnabled) schemas.push(CODE_MODE_SCHEMA);
  // 交互会话：宿主没实现 startSession/writeSession 就完全不注册，免得小逻学着用一个不存在的口
  if (caps.interactiveEnabled) schemas.push(WRITE_STDIN_SCHEMA);
  if (caps.sessionListEnabled) schemas.push(LIST_SESSIONS_SCHEMA);
  if (caps.serviceEnabled) schemas.push(START_SERVICE_SCHEMA, STOP_SERVICE_SCHEMA, SERVICE_STATUS_SCHEMA, SETUP_SERVICE_SCHEMA);
  if (caps.gitEnabled) schemas.push(GIT_SCHEMA);
  if (caps.visionEnabled) schemas.push(INSPECT_SCREEN_SCHEMA, OPERATE_UI_SCHEMA, READ_BROWSER_DOM_SCHEMA, NAVIGATE_BROWSER_SCHEMA);
  if (caps.renderEnabled) schemas.push(RENDER_SCREENSHOT_SCHEMA);
  if (caps.renderVerifyEnabled) schemas.push(VERIFY_PREVIEW_SCHEMA);
  // 整桌截屏/键鼠要开关，控件语义枚举不要：分两口注册，关着开关也留一条能看清桌面上有什么的路
  if (caps.desktopEnabled) schemas.push(DESKTOP_SCREENSHOT_SCHEMA, DESKTOP_OPERATE_SCHEMA);
  if (caps.uiaEnabled) schemas.push(DESKTOP_INSPECT_SCHEMA);
  if (caps.webEnabled) schemas.push(WEB_NAVIGATE_SCHEMA, WEB_DOM_SCHEMA, WEB_SCREENSHOT_SCHEMA, WEB_OPERATE_SCHEMA, WEB_EVAL_SCHEMA, WEB_RECORD_SCHEMA, WEB_REPLAY_SCHEMA);
  if (caps.reviewEnabled) schemas.push(REVIEW_CODE_SCHEMA);
  if (caps.sshEnabled) schemas.push(SSH_EXEC_SCHEMA);
  if (caps.browserEnabled) schemas.push(BROWSE_PAGE_SCHEMA);
  // 技能三件套：schema 常量定义在注册语句之后，故在函数尾单独追加
  if (caps.fsEnabled) schemas.push(LOAD_SKILL_SCHEMA, SAVE_SKILL_SCHEMA, INSTALL_SKILL_SCHEMA);
  // 插件安装流（模块4）：解压 + manifest 校验需要命令与文件两个通道都在
  if (caps.fsEnabled && caps.commandEnabled) schemas.push(INSTALL_PLUGIN_SCHEMA);
  // 仓库地图：只读扫描，fs 通道在就注册
  if (caps.fsEnabled) schemas.push(REPO_MAP_SCHEMA);
  // MCP 外部工具：服务器上报的 inputSchema 原样挂进工具面（描述加 [MCP] 前缀表明来源）
  for (const t of caps.mcpTools ?? []) {
    schemas.push({
      type: "function",
      function: {
        name: t.name,
        description: "[MCP] " + (t.description || "外部工具"),
        parameters: t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object", properties: {} },
      },
    });
  }
  // MCP 资源两件套（学 Codex：list_mcp_resources / read_mcp_resource 是内核内置工具，不是服务器工具）
  if (caps.mcpResourcesEnabled) {
    schemas.push(
      {
        type: "function",
        function: {
          name: "list_mcp_resources",
          description:
            "[MCP] 列出已连接 MCP 服务器声明的资源（文档/文件/数据条目）。老板问\"这个 MCP 服务器有什么资料/资源\"时先查这里，别猜 uri。",
          parameters: {
            type: "object",
            properties: { server: { type: "string", description: "可选：只看某个服务器" } },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "read_mcp_resource",
          description:
            "[MCP] 按 uri 读取 MCP 资源正文。uri 必须来自 list_mcp_resources 的结果；模板资源要同时给 server。",
          parameters: {
            type: "object",
            required: ["uri"],
            properties: {
              uri: { type: "string", description: "资源 uri（来自 list_mcp_resources）" },
              server: { type: "string", description: "可选：资源所属服务器" },
            },
          },
        },
      },
    );
  }
  // delegate_task（学 kimi-code collaboration 单层分治）：子循环独立上下文，只回流摘要，中间步骤不进主线
  const DELEGATE_TASK_SCHEMA = {
    type: "function",
    function: {
      name: "delegate_task",
      description:
        "派一个子任务给子代理独立执行（适合多源调研、大段资料梳理）：子循环有独立上下文，只回流最终摘要，中间步骤不占主线篇幅。子代理只能用检索/只读工具（web_search/读文件等），不能写文件、跑命令。单步小事自己做，别滥用。",
      parameters: {
        type: "object",
        properties: {
          goal: { type: "string", description: "子任务目标（写清要查什么/梳理什么、产出什么格式的结论）" },
          context: { type: "string", description: "子代理需要知道的背景（可选）" },
        },
        required: ["goal"],
      },
    },
  };
  schemas.push(DELEGATE_TASK_SCHEMA);
  const SET_GOAL_SCHEMA = {
    type: "function",
    function: {
      name: "set_goal",
      description:
        "设定长期目标（目标 + 验收标准）：设定后小逻每轮自动核对是否达成，达成即清除并汇报。老板给出跨轮次目标（'一直做到 XX 为止'/'盯住 YY 直到 ZZ'）时用；clear:true 清除目标。",
      parameters: {
        type: "object",
        properties: {
          goal: { type: "string", description: "目标描述（设定时必填）" },
          criteria: { type: "string", description: "验收标准（怎样算达成）" },
          clear: { type: "boolean", description: "传 true 清除当前目标" },
        },
      },
    },
  };
  schemas.push(SET_GOAL_SCHEMA);
  // 保险：工具名必须唯一（模型 API 强校验），同名只保留首个注册
  const seen = new Set<string>();
  return schemas.filter((schema) => {
    const fn = (schema as { function?: { name?: string } }).function;
    const name = fn?.name ?? "";
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}
