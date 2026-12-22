"use client";

import { useEffect, useState } from "react";
import type { NodeObj } from "mind-elixir";
import {
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  CornerUpLeft,
  Crosshair,
  LogOut,
  X,
} from "lucide-react";

export type NodeInspectorPatch = Partial<
  Pick<NodeObj, "tags" | "icons" | "note" | "hyperLink" | "image" | "style">
>;

interface Props {
  node: NodeObj;
  onApply: (patch: NodeInspectorPatch) => void;
  onClose: () => void;
  onMove: (direction: "up" | "down") => void;
  onInsertParent: () => void;
  onToggleCollapse: () => void;
  onFocus: () => void;
  onExitFocus: () => void;
}

const labelStyle = { display: "block", fontSize: 11, color: "#726f80", marginBottom: 4 };
const inputStyle = {
  width: "100%",
  boxSizing: "border-box" as const,
  padding: "5px 7px",
  border: "1px solid #d9dce3",
  borderRadius: 6,
  fontSize: 12,
  color: "#333",
  background: "#fff",
  outline: "none",
};
const actionStyle = {
  padding: "4px 7px",
  border: "1px solid #e2e5ea",
  borderRadius: 6,
  background: "#fff",
  color: "#555",
  fontSize: 11,
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
  gap: 3,
};

function splitList(text: string): string[] {
  return text.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
}

export function MindNodeInspector({
  node,
  onApply,
  onClose,
  onMove,
  onInsertParent,
  onToggleCollapse,
  onFocus,
  onExitFocus,
}: Props) {
  const [tags, setTags] = useState("");
  const [icons, setIcons] = useState("");
  const [note, setNote] = useState("");
  const [hyperLink, setHyperLink] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [imageWidth, setImageWidth] = useState("240");
  const [imageHeight, setImageHeight] = useState("160");
  const [fontSize, setFontSize] = useState("");
  const [color, setColor] = useState("");
  const [background, setBackground] = useState("");
  const [nodeWidth, setNodeWidth] = useState("");
  const [border, setBorder] = useState("");
  const [bold, setBold] = useState(false);
  const [strike, setStrike] = useState(false);

  useEffect(() => {
    setTags((node.tags ?? []).map((t) => (typeof t === "string" ? t : t.text)).join(", "));
    setIcons((node.icons ?? []).join(", "));
    setNote(node.note ?? "");
    setHyperLink(node.hyperLink ?? "");
    setImageUrl(node.image?.url ?? "");
    setImageWidth(String(node.image?.width ?? 240));
    setImageHeight(String(node.image?.height ?? 160));
    setFontSize(node.style?.fontSize ?? "");
    setColor(node.style?.color ?? "");
    setBackground(node.style?.background ?? "");
    setNodeWidth(node.style?.width ?? "");
    setBorder(node.style?.border ?? "");
    setBold(node.style?.fontWeight === "700" || node.style?.fontWeight === "bold");
    setStrike(node.style?.textDecoration === "line-through");
  }, [node]);

  function buildPatch(): NodeInspectorPatch {
    const tagList = splitList(tags);
    const iconList = splitList(icons);
    const style: NonNullable<NodeObj["style"]> = {};
    if (fontSize.trim()) style.fontSize = fontSize.trim();
    if (color.trim()) style.color = color.trim();
    if (background.trim()) style.background = background.trim();
    if (nodeWidth.trim()) style.width = /^\d+$/.test(nodeWidth.trim()) ? nodeWidth.trim() + "px" : nodeWidth.trim();
    if (border.trim()) style.border = border.trim();
    if (bold) style.fontWeight = "700";
    if (strike) style.textDecoration = "line-through";
    const url = imageUrl.trim();
    return {
      tags: tagList.length ? tagList : undefined,
      icons: iconList.length ? iconList : undefined,
      note: note.trim() || undefined,
      hyperLink: hyperLink.trim() || undefined,
      image: url
        ? {
            url,
            width: Math.min(800, Math.max(80, Number(imageWidth) || 240)),
            height: Math.min(800, Math.max(60, Number(imageHeight) || 160)),
            fit: "cover",
          }
        : undefined,
      style: Object.keys(style).length ? style : undefined,
    };
  }

  return (
    <div
      style={{
        position: "absolute",
        top: 8,
        right: 8,
        bottom: 8,
        width: 248,
        zIndex: 20,
        background: "#fff",
        border: "1px solid #e2e5ea",
        borderRadius: 10,
        boxShadow: "0 8px 28px rgba(17,24,39,.12)",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 10px", borderBottom: "1px solid #eef0f4" }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: "#333" }}>节点设置</span>
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 11, color: "#a2a0ae" }}>
          {node.topic}
        </span>
        <button type="button" style={{ ...actionStyle, padding: 3, border: 0 }} onClick={onClose} title="关闭节点设置">
          <X size={14} />
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: "#733ee4" }}>内容</div>
        <label style={labelStyle}>
          标签（逗号分隔）
          <input style={inputStyle} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="重要, 待办, 参考资料" />
        </label>
        <label style={labelStyle}>
          备注
          <textarea
            style={{ ...inputStyle, minHeight: 52, resize: "vertical" }}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="补充说明、来源、下一步"
          />
        </label>
        <label style={labelStyle}>
          链接
          <input style={inputStyle} value={hyperLink} onChange={(e) => setHyperLink(e.target.value)} placeholder="https://…" />
        </label>
        <label style={labelStyle}>
          图片 URL
          <input style={inputStyle} value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="https://…/image.png" />
        </label>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          <label style={labelStyle}>
            宽
            <input style={inputStyle} value={imageWidth} onChange={(e) => setImageWidth(e.target.value)} inputMode="numeric" />
          </label>
          <label style={labelStyle}>
            高
            <input style={inputStyle} value={imageHeight} onChange={(e) => setImageHeight(e.target.value)} inputMode="numeric" />
          </label>
        </div>

        <div style={{ fontSize: 11, fontWeight: 700, color: "#733ee4", marginTop: 2 }}>样式</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          <label style={labelStyle}>
            字号
            <input style={inputStyle} value={fontSize} onChange={(e) => setFontSize(e.target.value)} placeholder="13px" />
          </label>
          <label style={labelStyle}>
            宽度
            <input style={inputStyle} value={nodeWidth} onChange={(e) => setNodeWidth(e.target.value)} placeholder="160px" />
          </label>
          <label style={labelStyle}>
            文字色
            <input style={inputStyle} value={color} onChange={(e) => setColor(e.target.value)} placeholder="#333333" />
          </label>
          <label style={labelStyle}>
            背景色
            <input style={inputStyle} value={background} onChange={(e) => setBackground(e.target.value)} placeholder="#ffffff" />
          </label>
        </div>
        <label style={labelStyle}>
          边框
          <input style={inputStyle} value={border} onChange={(e) => setBorder(e.target.value)} placeholder="1px solid #733ee4" />
        </label>
        <div style={{ display: "flex", gap: 12, fontSize: 12, color: "#555" }}>
          <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            <input type="checkbox" checked={bold} onChange={(e) => setBold(e.target.checked)} /> 加粗
          </label>
          <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            <input type="checkbox" checked={strike} onChange={(e) => setStrike(e.target.checked)} /> 删除线
          </label>
        </div>
        <label style={labelStyle}>
          图标（emoji 或字符，逗号分隔）
          <input style={inputStyle} value={icons} onChange={(e) => setIcons(e.target.value)} placeholder="⭐, 🔥, 📌" />
        </label>

        <div style={{ fontSize: 11, fontWeight: 700, color: "#733ee4", marginTop: 2 }}>结构</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          <button type="button" style={actionStyle} onClick={() => onMove("up")} title="上移">
            <ArrowUp size={12} /> 上移
          </button>
          <button type="button" style={actionStyle} onClick={() => onMove("down")} title="下移">
            <ArrowDown size={12} /> 下移
          </button>
          <button type="button" style={actionStyle} onClick={onInsertParent} title="插入父节点">
            <CornerUpLeft size={12} /> 父级
          </button>
          <button type="button" style={actionStyle} onClick={onToggleCollapse} title="折叠或展开">
            <ChevronsUpDown size={12} /> 折叠
          </button>
          <button type="button" style={actionStyle} onClick={onFocus} title="聚焦该节点">
            <Crosshair size={12} /> 聚焦
          </button>
          <button type="button" style={actionStyle} onClick={onExitFocus} title="退出聚焦">
            <LogOut size={12} /> 退出
          </button>
        </div>
      </div>

      <div style={{ display: "flex", gap: 6, padding: 8, borderTop: "1px solid #eef0f4" }}>
        <button
          type="button"
          style={{ ...actionStyle, flex: 1, justifyContent: "center", borderColor: "#733ee4", background: "#733ee4", color: "#fff" }}
          onClick={() => onApply(buildPatch())}
        >
          应用
        </button>
        <button
          type="button"
          style={{ ...actionStyle, flex: 1, justifyContent: "center" }}
          onClick={() => {
            onApply(buildPatch());
            onClose();
          }}
        >
          完成
        </button>
      </div>
    </div>
  );
}
