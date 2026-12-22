import { readFile, readdir, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "../../db";
import { assets } from "../../db/schema";
import { getFileBucket, storeAsset } from "./asset-kernel";

const MIME_BY_EXTENSION: Record<string, string> = {
  ".md": "text/markdown;charset=utf-8",
  ".txt": "text/plain;charset=utf-8",
  ".html": "text/html;charset=utf-8",
  ".json": "application/json;charset=utf-8",
  ".yaml": "text/yaml;charset=utf-8",
  ".yml": "text/yaml;charset=utf-8",
  ".js": "text/javascript;charset=utf-8",
  ".cjs": "text/javascript;charset=utf-8",
  ".css": "text/css;charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".zip": "application/zip",
};

async function listFiles(root: string, dir = root): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
    for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      files.push(...(await listFiles(root, path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

function descriptionFor(relativePath: string) {
  if (relativePath.includes("07-skill-package")) return "第⑦站可安装 Skill 包";
  const stage = relativePath.match(/^0([1-7])-/);
  return stage ? `七站重建 · 第${Number(stage[1])}站产物` : "七站重建产物";
}

export async function publishRebuildArtifacts(input: {
  workspaceId: string;
  canvasId: string;
  dir: string;
}) {
  const db = await getDb();
  const bucket = await getFileBucket();
  const files = await listFiles(input.dir);
  const published: Array<{
    id: string;
    name: string;
    uri: string;
    size: number;
    path: string;
  }> = [];
  for (const path of files.slice(0, 80)) {
    const stat = await import("node:fs/promises").then((fs) => fs.stat(path));
    if (!stat.size) continue;
    const relativePath = relative(input.dir, path).replaceAll("\\", "/");
    const sourceRef = `rebuild-artifact:${input.canvasId}:${relativePath}`.slice(0, 240);
    const existing = await db
      .select({
        id: assets.id,
        uri: assets.uri,
        name: assets.name,
        size: assets.size,
      })
      .from(assets)
      .where(
        and(
          eq(assets.workspaceId, input.workspaceId),
          eq(assets.sourceRef, sourceRef),
          isNull(assets.trashedAt),
        ),
      )
      .limit(1);
    if (existing[0]) {
      published.push({ ...existing[0], path: relativePath });
      continue;
    }
    const bytes = await readFile(path);
    const stored = await storeAsset(db, bucket, {
      workspaceId: input.workspaceId,
      name: relativePath.replaceAll("/", " · "),
      mimeType:
        MIME_BY_EXTENSION[extname(path).toLowerCase()] ??
        "application/octet-stream",
      bytes: new Uint8Array(bytes).buffer,
      tags: ["七站产物", "重建流水线", input.canvasId.slice(0, 8)],
      description: descriptionFor(path),
      sourceType: "rebuild-artifact",
      sourceRef,
      metadata: {
        canvasId: input.canvasId,
        relativePath,
      },
    });
    const asset = stored;
    published.push({
      id: asset.id,
      name: asset.name,
      uri: asset.uri,
      size: asset.size,
      path: relativePath,
    });
  }
  return published;
}
