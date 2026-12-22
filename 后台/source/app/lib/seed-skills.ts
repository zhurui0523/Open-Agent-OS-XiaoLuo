/**
 * 官方种子技能：解决技能生态的数量问题——机制已齐（技能三件套 + 技能市场），
 * 但新用户工作区与市场都是空的。产品自带一套官方技能，双路播种：
 * 1) seedUserSkills：工作区创建时落盘 skills/（同名不覆盖，用户可自由删改）；
 * 2) seedOfficialMarket：市场目录缺官方条目时补种，能力中心技能市场开箱有货。
 */

import fs from "node:fs/promises";
import path from "node:path";

export interface SeedSkill {
  name: string;
  skillMd: string;
}

export const OFFICIAL_PUBLISHER_ID = "xiaoluo-official";
const OFFICIAL_PUBLISHER_NAME = "小逻官方";

export const SEED_SKILLS: SeedSkill[] = [
  {
    name: "make-ppt",
    skillMd: ["---","name: make-ppt","description: 把主题做成单文件 HTML 16:9 幻灯片，键盘翻页","whenToUse: 老板要 PPT / 幻灯片 / 演示稿时用这个","---","","1. 先和老板确认主题、受众、页数、风格；已给的信息不重复问。","2. 用 write_code 生成单文件 HTML：每页 16:9 全屏，一页一节，大字号、少字、多要点。","3. 支持左右方向键翻页与页码指示。","4. preview_code 自检后交付，告诉老板可按页增删调整。"
    ].join("\n"),
  },
  {
    name: "data-analysis-report",
    skillMd: ["---","name: data-analysis-report","description: 清洗聚合数据后产出带图表的 HTML 分析报告","whenToUse: 老板给数据（文件/粘贴）要分析报告、复盘、图表时用","---","","1. 确认数据来源（上传文件 / 粘贴表格）与要回答的问题。","2. 数据落盘工作区，write_code 写 Node 清洗聚合脚本。","3. run_command 跑脚本，输出关键指标数字。","4. write_code 生成 HTML 报告页：结论先行，SVG/CSS 图表，明细表殿后。","5. preview_code 自检后交付报告；数字必须来自脚本结果，不许编造。"
    ].join("\n"),
  },
  {
    name: "game-prototype",
    skillMd: ["---","name: game-prototype","description: 单文件 HTML5 可玩小游戏原型（canvas 主循环）","whenToUse: 老板要做游戏 / 小游戏 / 互动 demo 时用","---","","1. 确认玩法核心：操作方式、得分规则、失败条件；优先单屏小游戏。","2. write_code 单文件 HTML5：canvas 渲染 + requestAnimationFrame 主循环 + 键盘/鼠标控制 + 计分与重开。","3. preview_code 自检可玩性：控制响应、碰撞判定、失败后能重开。","4. 按老板反馈迭代，一次只改需要改的部分。"
    ].join("\n"),
  },
  {
    name: "ai-drama",
    skillMd: ["---","name: ai-drama","description: AI 剧流水线：剧本分镜 → 画布产图配乐 → HTML 播放页","whenToUse: 老板要做短剧 / AI 剧 / 有声故事 / 分镜视频时用","---","","1. 写迷你剧本：主题、3~6 幕，每幕含台词、画面描述、情绪基调。","2. 产出分镜表：幕次 / 台词 / 画面描述 / 配乐建议，先给老板过目。","3. 引导老板在画布按分镜生成场景图与配乐（图片、音乐生成卡已就位）。","4. write_code 生成 HTML 播放页：按幕展示场景图 + 台词字幕 + 自动/手动翻页。","5. preview_code 自检后交付整剧。"
    ].join("\n"),
  },
  {
    name: "weekly-report",
    skillMd: ["---","name: weekly-report","description: 盘点工作区产出，四段式生成周报","whenToUse: 老板要周报 / 工作总结 / 进展汇报时用","---","","1. 用 list_dir / read_file 盘点工作区本周产出文件与记录。","2. 四段式成稿：本周进展 / 问题与风险 / 下周计划 / 需要的支持。","3. 每条进展附事实依据（文件名、时间），没数据就直说，不编。","4. 老板要文档版时结合 make-docx 技能输出 Word。"
    ].join("\n"),
  },
  {
    name: "static-site-deploy",
    skillMd: ["---","name: static-site-deploy","description: 静态站闭环：写页面 → 预览 → 起服务 → 部署","whenToUse: 老板要上线静态网页 / 部署站点时用","---","","1. write_code 产出站点文件（index.html + 资源）到独立目录。","2. preview_code 自检页面渲染与交互。","3. start_service 起本地服务验证可访问。","4. deploy_program 部署，拿到地址后把访问链接与说明交付老板。"
    ].join("\n"),
  },
  {
    name: "make-docx",
    skillMd: ["---","name: make-docx","description: 用 docx 库生成 Word 文档（标题/段落/表格）","whenToUse: 老板要 Word / docx 文档时用","---","","1. 确认文档结构：标题、章节、是否需要表格。","2. run_command 在工作区执行 npm i docx（已装则跳过）。","3. write_code 写生成脚本：用 docx 库组装标题、段落、表格。","4. run_command 跑脚本产出 .docx，告知老板文件位置。"
    ].join("\n"),
  },
  {
    name: "todo-app",
    skillMd: ["---","name: todo-app","description: 单文件 HTML 待办清单应用模板（localStorage 持久化）","whenToUse: 老板要待办 / 任务清单 / 小工具页面时用","---","","1. write_code 单文件 HTML 待办：添加 / 完成 / 删除，localStorage 持久化。","2. preview_code 自检：添加、勾选、刷新不丢数据。","3. 按老板需求加功能：筛选、截止日期、拖拽排序。"
    ].join("\n"),
  },
  {
    name: "prototype-studio",
    skillMd: ["---","name: prototype-studio","description: 多页可点 HTML 原型：页面清单 → 逐页产出 → 静态服务 → 原型页签预览","whenToUse: 老板要原型 / 界面草稿 / App 或网站改版预览 / 重建流水线的原型站时用","---","","1. 先确认要哪几个页面、每页核心交互一句话；信息不全先问老板。","2. write_file 建 prototypes/<slug>/pages.md：markdown 表（页面 | 文件名 | 核心交互 | 跳转去向）。","3. write_file 逐页产出 HTML 到同一目录：index.html 为首页；页面间用相对链接 <a href='xx.html'> 真实可点，交互写内联 JS，样式写死在文件里，不引外部资源。","4. setup_service（kind=static，path=prototypes/<slug>）起服务；把返回 URL 原样告诉老板，并说明结果面板 →「原型」页签可点页面清单预览、可切手机/平板/桌面宽度。","5. 老板要改时只改对应页面文件；服务还在就别重起，提醒刷新原型页签即可。","","产物纪律：一个原型一个 slug 目录；重做新版本用新 slug 目录，不覆盖旧原型（结果去向）。"
    ].join("\n"),
  },
  {
    name: "mindmap",
    skillMd: ["---","name: mindmap","description: 把内容做成层级 markdown 导图产物（maps/*.md），导图页签可视化","whenToUse: 老板要思维导图 / 脑图 / 把方案结构化 / 重建流水线的导图站时用","---","","1. 组织层级 markdown：# 主题；## 分支；更深用 - 列表（每项前缀“减号空格”），每深一级缩进两个空格；不要放代码块。","2. write_file 写到 maps/<名字>.md（中文名可以）。","3. 告诉老板在结果面板 →「导图」页签打开：可缩放折叠、双击改字、改完点保存写回同一路径。","4. 老板要调整结构时：read_file 读回该文件改后写回，不新开文件、不动别的导图（结果去向）。"
    ].join("\n"),
  },
  {
    name: "threejs-scene-replicator",
    skillMd: [
      "---",
      "name: threejs-scene-replicator",
      "description: 看图复刻 3D 场景：单文件 Three.js，先灰模对构图，再用无头截图看图返工，对齐光色/结构/粒子",
      "whenToUse: 老板给一张参考图/截图要做可交互 3D 场景、WebGL 复刻、Three.js 画面还原时用",
      "---",
      "",
      "原则：参考图是唯一基准；先灰模对齐构图，再上光色材质，再补粒子特效；必须自己截图看图返工，禁止写完就交。",
      "",
      "1. 先拆参考图（写代码前，用几行写下事实表）：",
      "   - 画幅比例（如 1308×2880 ≈ 0.454 竖幅）与用途；",
      "   - 主体与包围盒：主体中心 x、最高点 y、水线/底座 y 各占画面比例；",
      "   - 光色：天空/远景/水面/主体的色相与明暗，冷暗部与暖亮部对比；",
      "   - 结构清单（例：双层六角攒尖亭 = 台基/柱/额枋/两重檐/上层花格窗/金顶宝刹）；",
      "   - 氛围：天气、雾、雪/雨方向、倒影、岸灯与建筑灯火。",
      "2. 技术路线：默认单文件 HTML + Three.js（jsDelivr：https://fastly.jsdelivr.net/npm/three@0.160.0，importmap 映射 three 与 three/addons/）。几何与贴图全部程序化（CanvasTexture / ShaderMaterial），不引外部贴图，无构建步骤。",
      "3. 先灰模对构图（关键）：",
      "   - 页面用参考图同比例竖幅容器（如 width:min(100vw,45.43vh); height:100vh），确定相机 FOV（32–40）与参考机位；",
      "   - 先用简单几何摆主体，render_screenshot 截一张，量最高点/底座/中心位置；偏差大就改相机，不要先堆细节；",
      "   - 用 OrbitControls 做自由视角时：其构造函数会 update 并覆盖相机朝向，必须在创建后再 applyRefCamera()；参考机位下禁用 controls。",
      "4. 光色与材质：",
      "   - 统一 PALETTE 常量（天空/云/雾/水/树/主体/雪），先压暗环境再补主光与暖色点光；冷暗部 + 暖亮部；",
      "   - 屋顶/柱/额枋用暖色主光 + 少量 emissive；水面用 Reflector + 自定义 shader 扰动反射 UV，做竖长倒影；",
      "   - 后期：RenderPass → UnrealBloomPass（只给发光体，threshold≈0.8，strength 0.3–0.5）→ 调色/暗角/颗粒 → OutputPass → FXAA；渲染器 ACESFilmic，exposure≈0.95。",
      "5. 自然物与粒子：",
      "   - 远岸树：InstancedMesh 多团块 + instanceColor；岸灯用小球 + Sprite 光晕（fog:false）；",
      "   - 雪/雨：InstancedBufferGeometry 拉长面片 + ShaderMaterial，分近/中/远/镜头前虚焦 4 层；必须 side: THREE.DoubleSide，否则背面剔除导致完全看不见；每片加随机风向偏转。",
      "6. 看图返工循环（核心）：",
      "   - 调 render_screenshot：本地文件给 file（如 index.html?clean=1&t=12.6），已起服务给 url；width/height 与参考图同比例（如 654×1440 或 924×2034），waitMs 2500–4000，label 用 v1/v2…；",
      "   - 看返回图片 + consoleErrors，一次只改一个最大问题（先构图，再光色，再细节），改完再截；建议 4–8 轮；",
      "   - 停止条件：console 无报错；最高点/底座/中心三处比例与参考差 < 3%；主体结构、倒影、雪感、远岸灯带都成立。",
      "7. 交付：保留 index.html 与最终预览图；说明交互方式（参考机位/自由视角、效果滑块）。需要线上就用发布插件或在线页面能力，别把本地路径当线上链接。",
      "",
      "常见坑：",
      "- 页面出来但截图空白/无雪：先看 consoleErrors；WebGL 无头渲染 render_screenshot 已内置 SwiftShader；",
      "- CDN 加载慢或断网：waitMs 加到 4000–6000；仍失败检查网络或改用本地 three 包；",
      "- render_screenshot 提示模型无视觉能力时图片不会附入上下文：只能看 consoleErrors 与页面结构，不要声称自己看过图。",
    ].join("\n"),
  },
];

/** 用户侧播种：落盘工作区 skills/（同名不覆盖，用户自己的技能优先） */
export async function seedUserSkills(userWorkspaceRoot: string): Promise<void> {
  for (const seed of SEED_SKILLS) {
    const dir = path.join(userWorkspaceRoot, "skills", seed.name);
    try {
      await fs.access(path.join(dir, "SKILL.md"));
      continue;
    } catch { /* 不存在才播种 */ }
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "SKILL.md"), seed.skillMd, "utf8");
  }
}

/** 市场侧播种：官方发布者目录缺条目时补种（publisherId 独立，用户无法下架） */
export async function seedOfficialMarket(marketRoot: string): Promise<void> {
  const ownerDir = path.join(marketRoot, OFFICIAL_PUBLISHER_ID);
  for (const seed of SEED_SKILLS) {
    const dir = path.join(ownerDir, seed.name);
    try {
      await fs.access(path.join(dir, "SKILL.md"));
      continue;
    } catch { /* 缺条目才播种 */ }
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "SKILL.md"), seed.skillMd, "utf8");
    await fs.writeFile(
      path.join(dir, "meta.json"),
      JSON.stringify({
        publisherId: OFFICIAL_PUBLISHER_ID,
        publisherName: OFFICIAL_PUBLISHER_NAME,
        publishedAt: new Date().toISOString(),
      }),
      "utf8",
    );
  }
}
