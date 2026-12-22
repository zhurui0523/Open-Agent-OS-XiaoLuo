"use client";

import { ArrowRight, Check, Sparkles } from "lucide-react";

const FLOW_STEPS = [
  { title: "识别缺口", detail: "对话中发现当前能力不足" },
  { title: "检索 Registry", detail: "先找可复用能力" },
  { title: "复用 / 组合", detail: "优先复用，其次组合" },
  { title: "受控生成", detail: "按需生成 Skill / Agent / 插件" },
  { title: "自测并自动上架", detail: "写完先跑自测门禁，通过后自动上架能力市场" },
];

export function DceGapCard({
  defaultTask,
  onNavigate,
}: {
  defaultTask: string;
  onNavigate: (view: "factory" | "capabilities") => void;
}) {
  return (
    <section className="brain-gap-card">
      <header>
        <div>
          <span className="eyebrow">DYNAMIC CAPABILITY ENGINE</span>
          <h3>能力缺口与自动补齐</h3>
        </div>
        <button type="button" onClick={() => onNavigate("factory")}>
          去创建工厂 <ArrowRight size={14} />
        </button>
      </header>

      <div className="brain-gap-body">
        <span className="brain-gap-icon">
          <Sparkles size={16} />
        </span>
        <div>
          <b>只展示判断与补齐流程</b>
          <p>实际生产由右侧对话推进；这里不再单独输入任务或触发分析。</p>
        </div>
      </div>

      {defaultTask ? (
        <div className="brain-gap-task">
          <span>当前任务</span>
          <p title={defaultTask}>{defaultTask}</p>
        </div>
      ) : null}

      <ol className="brain-gap-flow" aria-label="能力缺口自动补齐流程">
        {FLOW_STEPS.map((step, index) => (
          <li key={step.title}>
            <span>{index + 1}</span>
            <div>
              <b>{step.title}</b>
              <small>{step.detail}</small>
            </div>
          </li>
        ))}
      </ol>

      <p className="brain-gap-note">
        <Check size={12} />
        生成物先在隔离环境验证，通过后才注册；失败可回滚。
      </p>
    </section>
  );
}
