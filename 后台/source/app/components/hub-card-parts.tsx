"use client";

import type { ReactNode } from "react";

export type HubTone = "ok" | "warn" | "off" | "blue";

export interface HubStatusRow {
  label: string;
  value: ReactNode;
  tone?: HubTone;
}

/** 模型广场同款浅蓝状态信息盒：左标签右加粗值，两行。 */
export function HubStatusBox({ rows }: { rows: HubStatusRow[] }) {
  return (
    <div className="hub-status-box">
      {rows.map((row) => (
        <div className="hub-status-row" key={row.label}>
          <span>{row.label}</span>
          <b className={row.tone ? `is-${row.tone}` : ""}>{row.value}</b>
        </div>
      ))}
    </div>
  );
}

/** 模型广场同款虚线分隔规格列表。 */
export function HubSpecs({
  rows,
}: {
  rows: Array<[string, ReactNode] | null | false | undefined>;
}) {
  const visible = rows.filter(
    (row): row is [string, ReactNode] =>
      Boolean(row) && row !== null && row !== false,
  );
  if (!visible.length) return null;
  return (
    <dl className="hub-specs">
      {visible.map(([key, value]) => (
        <div className="hub-spec-row" key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 卡片底部左侧的状态圆点 + 状态文案。 */
export function HubAvail({
  tone = "ok",
  label,
}: {
  tone?: HubTone;
  label: string;
}) {
  return (
    <span className={`hub-avail is-${tone}`}>
      <i aria-hidden="true" />
      {label}
    </span>
  );
}