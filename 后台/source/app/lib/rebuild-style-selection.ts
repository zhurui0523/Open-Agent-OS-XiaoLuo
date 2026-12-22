export type RebuildStyleChoice = "1" | "2" | "3";

export type RebuildStyleOption = {
  id: RebuildStyleChoice;
  title: string;
  body: string;
};

function optionBody(text: string, heading: string, nextHeadings: string[]) {
  const start = text.indexOf(heading);
  if (start < 0) return "";
  const after = text.slice(start + heading.length);
  const end = nextHeadings
    .map((next) => after.indexOf(next))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0];
  return (end === undefined ? after : after.slice(0, end)).trim().slice(0, 2400);
}

export function extractRebuildStyleOptions(text: string): RebuildStyleOption[] {
  const definitions: Array<{
    id: RebuildStyleChoice;
    heading: string;
    next: string[];
  }> = [
    {
      id: "1",
      heading: "## 风格方案一",
      next: ["## 风格方案二", "## 风格方案三", "## 选择提示"],
    },
    {
      id: "2",
      heading: "## 风格方案二",
      next: ["## 风格方案三", "## 选择提示"],
    },
    {
      id: "3",
      heading: "## 风格方案三",
      next: ["## 选择提示", "## 设计 Token"],
    },
  ];
  return definitions.map((item) => {
    const body = optionBody(text, item.heading, item.next);
    const firstLine =
      body
        .split(/\r?\n/)
        .map((line) => line.replace(/^[-*#\s]+/, "").trim())
        .find(Boolean) ?? "";
    return {
      id: item.id,
      title:
        item.id === "3"
          ? "方案三 · 自定义"
          : `方案${item.id === "1" ? "一" : "二"} · ${firstLine.slice(0, 34)}`,
      body,
    };
  });
}

export function withRebuildStyleSelection(
  text: string,
  choice: RebuildStyleChoice,
  custom: string,
) {
  const marker = "## 已选择风格";
  const before = text.includes(marker)
    ? text.slice(0, text.indexOf(marker)).trimEnd()
    : text;
  const selectionLine =
    choice === "3"
      ? `- 选择：3（用户自定义）\n- 自定义描述：${custom}`
      : `- 选择：${choice}（方案${choice === "1" ? "一" : "二"}）`;
  return `${before}\n\n${marker}\n${selectionLine}\n`;
}

export const REBUILD_SPEC_CONFIRM_SECTIONS = [
  "## 风格选择",
  "## 行为用例",
  "## 宿主适配契约",
  "## 截图基线",
] as const;

export function missingRebuildSpecSections(text: string) {
  return REBUILD_SPEC_CONFIRM_SECTIONS.filter((section) => !text.includes(section));
}

export function withRebuildSpecConfirmation(
  text: string,
  decision: "confirm" | "reject",
  note: string,
) {
  const marker = "## 人工确认";
  const before = text.includes(marker)
    ? text.slice(0, text.indexOf(marker)).trimEnd()
    : text;
  return `${before}\n\n${marker}\n- 结论：${
    decision === "confirm" ? "确认" : "退回修改"
  }${note ? `\n- 备注：${note}` : ""}\n- 时间：${new Date().toISOString()}\n`;
}
