export type RebuildOutputContract = {
  version: "1.0";
  stage: number;
  requiredSections: string[];
  codeFence?: string;
  fileBlocks?: string;
  rules: string[];
};

const CONTRACTS: Record<number, RebuildOutputContract> = {
  1: {
    version: "1.0",
    stage: 1,
    requiredSections: ["## 功能树", "## 模块图", "## 调用与数据流", "## 未确认项"],
    codeFence: "mermaid",
    rules: [
      "功能树必须覆盖核心场景与边界场景",
      "每个模块写清输入、输出、依赖",
      "未确认项单独列出，不得编造事实",
    ],
  },
  2: {
    version: "1.0",
    stage: 2,
    requiredSections: ["## 页面流", "## 状态机", "## 原型代码"],
    codeFence: "html",
    rules: [
      "原型必须是一个可直接打开的独立 HTML 文件",
      "只允许一个 ```html 代码块，且包含完整 <html> 文档",
      "空态、错误态、加载态齐全",
    ],
  },
  3: {
    version: "1.0",
    stage: 3,
    requiredSections: [
      "## 风格方案一",
      "## 风格方案二",
      "## 风格方案三",
      "## 选择提示",
      "## 设计 Token",
      "## 截图基线",
    ],
    codeFence: "json",
    rules: [
      "三套风格全部先用文字表达，不生成图片；每套都写清名称、关键词、色板、字体、间距、圆角、动效和适用场景",
      "方案一、方案二是可直接采用的完整建议，必须能落到 CSS 变量",
      "方案三是“用户自己定一个风格”：不要预设具体风格，给出填空模板和 3 个示例方向，等用户补充描述后再生成",
      "选择提示必须明确：回复 1 采用方案一，回复 2 采用方案二，回复 3 并补充描述则按用户描述生成；用户未选择时默认方案一",
      "末尾只允许一个 ```json 代码块，默认对应方案一，必须包含 colors、typography、spacing、radius、motion 五个键",
      "截图基线只作验收参考，不进入发布包；不抠原素材",
    ],
  },
  4: {
    version: "1.0",
    stage: 4,
    requiredSections: [
      "## 风格选择",
      "## 接口清单",
      "## 行为用例",
      "## 截图基线",
      "## 宿主适配契约",
      "## 技术选型",
      "## 局限声明",
    ],
    rules: [
      "风格选择必须写明采用的方案：1=方案一、2=方案二、3=用户自定义；未选择时写“默认方案一”",
      "行为用例表必须包含：用例、输入、期望输出、判定方式",
      "每条用例必须可执行，禁止只写“功能正常”",
      "截图基线写清页面、视口、状态与允许偏差口径",
      "宿主适配契约必须写清程序形态（Web/Electron/CLI/服务）、入口命令、宿主口映射、权限档、结果去向与 SKILL 调用方式",
      "技术选型写明替换依赖与宿主接口映射",
    ],
  },
  5: {
    version: "1.0",
    stage: 5,
    requiredSections: ["## 重开发说明", "## 自验收", "## 文件清单"],
    rules: [
      "代码必须用 write_file 真实落到 rebuild/<canvasId>/05-code/ 下，禁止只把代码贴在回复里",
      "文件清单必须逐行写相对路径与行数",
      "自验收必须写清实际执行的命令、退出码与输出摘要；没有跑就写“未跑”并说明原因",
      "必须包含 package.json 与可运行入口",
      "不得复制原件受限代码或素材",
    ],
  },
  6: {
    version: "1.0",
    stage: 6,
    requiredSections: ["## 验收结论", "## 行为用例结果", "## 截图对比", "## 问题清单"],
    rules: [
      "用例结果表必须逐条给出通过/失败，不得汇总代替",
      "有 05-code/package.json 时，必须记录 test、build/typecheck 的实际命令与退出码",
      "截图对比要写允许偏差与失败原因",
      "存在失败项时结论必须是 blocked，不得写通过",
      "blocked 必须列出回注站号（⑤代码/④规格/②原型）与具体待修项",
    ],
  },
  7: {
    version: "1.0",
    stage: 7,
    requiredSections: [
      "### 产物一：SKILL.md",
      "### 产物二：canvas.template.yaml",
      "### 产物三：result-routing.yaml",
    ],
    rules: [
      "SKILL.md 必须是 ```markdown 代码块，并以 --- frontmatter 开头",
      "canvas.template.yaml 必须是 ```yaml 代码块，包含 nodes 与 edges",
      "result-routing.yaml 必须声明文件、剪贴板、覆盖/另存的去向",
      "三个产物缺一不可，缺任何一个视为本站失败",
    ],
  },
};

export function rebuildOutputContract(stage: number) {
  return CONTRACTS[stage] ?? null;
}

export function rebuildContractPrompt(contract: RebuildOutputContract | null) {
  if (!contract) return "";
  const lines = [
    "输出契约（必须严格遵守，违反即本站失败）：",
    `- 必须包含章节：${contract.requiredSections.join(" / ")}`,
  ];
  if (contract.codeFence) {
    lines.push(`- 代码块语言：${contract.codeFence}`);
  }
  if (contract.fileBlocks) {
    lines.push(`- 文件块格式：${contract.fileBlocks}`);
  }
  lines.push(...contract.rules.map((rule) => `- ${rule}`));
  return lines.join("\n");
}

export function missingRebuildSections(
  text: string,
  contract: RebuildOutputContract | null | undefined,
) {
  if (!contract) return [];
  return contract.requiredSections.filter((section) => !text.includes(section));
}
