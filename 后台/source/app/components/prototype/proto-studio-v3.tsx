"use client";

import type { ProtoDoc } from "./core/types";
import { Editor } from "./proto-editor";
import { saveStudioDoc } from "./v3-io";

export interface PrototypeStudioV3Props {
  slug: string;
  doc: ProtoDoc;
  onSaved?: (doc: ProtoDoc) => void;
  projects?: string[];
  onSelectProject?: (slug: string) => void;
  onNewProject?: () => void;
}

/**
 * 宿主适配层：把独立编辑器接到小逻后台。
 * 存档走 tools 的 fs 接口（prototypes/<slug>/prototype.json），存档格式 version:3。
 */
export function PrototypeStudioV3({ slug, doc, onSaved, projects, onSelectProject, onNewProject }: PrototypeStudioV3Props) {
  return (
    <Editor
      fill
      slug={slug}
      doc={doc}
      onSave={async (next) => {
        await saveStudioDoc(slug, next);
      }}
      onSaved={(next) => onSaved?.(next)}
      projects={projects}
      onSelectProject={onSelectProject}
      onNewProject={onNewProject}
    />
  );
}
