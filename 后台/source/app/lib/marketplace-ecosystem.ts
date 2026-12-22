/**
 * P7 Marketplace 扩展层。
 *
 * Package 的安装 / 版本 / 能力仍在 MySQL（P0–P6 的统一链路）；
 * 本文件只补 Marketplace 专属元数据：上架状态、分类标签、依赖、评价、
 * 安装计数和回滚记录，避免给 Kernel 增加第二套包管理。
 */
import { and, desc, eq, ne, inArray } from "drizzle-orm";
import fs from "node:fs/promises";
import path from "node:path";
import { getDb } from "../../db";
import { packages, packageVersions } from "../../db/schema";
import type { XiaoLuoPackageManifest } from "./package-contract";
import { packageAccessScope } from "./registry-access";

const ECOSYSTEM_ROOT = path.resolve(process.cwd(), ".data", "ecosystem");
const MARKET_FILE = path.join(ECOSYSTEM_ROOT, "marketplace.json");

export interface MarketplaceVersionRecord {
  version: string;
  packageId: string;
  dependencies: Array<{ id: string; version: string; optional?: boolean }>;
  capabilityKeys: string[];
  changelog?: string;
  publishedAt: string;
  signature?: string | null;
  publisherKeyId?: string | null;
  yanked?: boolean;
  deprecated?: boolean;
}

export interface MarketplaceReviewRecord {
  id: string;
  userId: string;
  displayName: string;
  rating: number;
  comment: string;
  createdAt: string;
}

export interface MarketplaceListingRecord {
  packageKey: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  publisher: {
    id: string;
    username: string;
    displayName: string;
  };
  status: "listed" | "unlisted" | "archived";
  createdAt: string;
  updatedAt: string;
  versions: MarketplaceVersionRecord[];
  reviews: MarketplaceReviewRecord[];
  installs: Array<{
    workspaceId: string;
    userId: string;
    version: string;
    installedAt: string;
  }>;
  rollbacks: Array<{
    fromVersion: string;
    toVersion: string;
    actorUserId: string;
    at: string;
  }>;
}

interface MarketplaceStore {
  version: 1;
  listings: MarketplaceListingRecord[];
}

let writeChain: Promise<unknown> = Promise.resolve();

async function readStore(): Promise<MarketplaceStore> {
  try {
    const raw = await fs.readFile(MARKET_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<MarketplaceStore>;
    return {
      version: 1,
      listings: Array.isArray(parsed.listings)
        ? (parsed.listings as MarketplaceListingRecord[])
        : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: 1, listings: [] };
    }
    throw error;
  }
}

async function mutateStore<T>(
  mutator: (store: MarketplaceStore) => T | Promise<T>,
): Promise<T> {
  const run = writeChain.then(async () => {
    const store = await readStore();
    const result = await mutator(store);
    await fs.mkdir(ECOSYSTEM_ROOT, { recursive: true });
    const temp = `${MARKET_FILE}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(store, null, 2), "utf8");
    await fs.rename(temp, MARKET_FILE);
    return result;
  });
  writeChain = run.catch(() => undefined);
  return run;
}

function parseManifest(value: string): XiaoLuoPackageManifest | null {
  try {
    return JSON.parse(value) as XiaoLuoPackageManifest;
  } catch {
    return null;
  }
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function dateText(value: unknown) {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return String(value);
}

export function marketplaceCategory(manifest: XiaoLuoPackageManifest) {
  if (manifest.type === "agent") return "agent";
  if (manifest.type === "workflow") return "workflow";
  if (manifest.type === "skill") return "skill";
  if (manifest.type === "plugin") return manifest.app ? "app" : "plugin";
  return "component";
}

export function versionRecordFromManifest(
  manifest: XiaoLuoPackageManifest,
  packageId: string,
  changelog = "",
  signature?: string,
  publisherKeyId?: string,
): MarketplaceVersionRecord {
  const capabilities = [
    ...(manifest.contributes?.skills ?? []),
    ...(manifest.contributes?.agents ?? []),
    ...(manifest.contributes?.workflows ?? []),
    ...(manifest.contributes?.nodes ?? []),
  ].map((item) => item.id);
  return {
    version: manifest.version,
    packageId,
    dependencies: manifest.dependencies?.packages ?? [],
    capabilityKeys: capabilities,
    ...(changelog.trim() ? { changelog: changelog.trim().slice(0, 2000) } : {}),
    publishedAt: new Date().toISOString(),
    ...(signature ? { signature } : {}),
    ...(publisherKeyId ? { publisherKeyId } : {}),
  };
}

export async function upsertMarketplaceListing(input: {
  manifest: XiaoLuoPackageManifest;
  packageId: string;
  publisher: {
    id: string;
    username: string;
    displayName: string;
  };
  changelog?: string;
  tags?: string[];
  signature?: string;
  publisherKeyId?: string;
}) {
  if (packageAccessScope(input.manifest) !== "marketplace") {
    throw new Error("只有 access.scope=marketplace 的组件才能上架");
  }
  return mutateStore((store) => {
    const now = new Date().toISOString();
    let listing = store.listings.find(
      (item) => item.packageKey === input.manifest.id,
    );
    if (!listing) {
      listing = {
        packageKey: input.manifest.id,
        name: input.manifest.name,
        description: input.manifest.description ?? "",
        category: marketplaceCategory(input.manifest),
        tags: input.tags?.slice(0, 10) ?? [],
        publisher: input.publisher,
        status: "listed",
        createdAt: now,
        updatedAt: now,
        versions: [],
        reviews: [],
        installs: [],
        rollbacks: [],
      };
      store.listings.push(listing);
    }
    listing.name = input.manifest.name;
    listing.description = input.manifest.description ?? listing.description;
    listing.category = marketplaceCategory(input.manifest);
    listing.publisher = input.publisher;
    listing.status = "listed";
    listing.updatedAt = now;
    if (input.tags?.length) {
      listing.tags = [...new Set(input.tags)].slice(0, 10);
    }
    const version = versionRecordFromManifest(
      input.manifest,
      input.packageId,
      input.changelog,
      input.signature,
      input.publisherKeyId,
    );
    const existing = listing.versions.find(
      (item) => item.version === version.version,
    );
    if (existing) Object.assign(existing, version);
    else listing.versions.unshift(version);
    listing.versions.sort((a, b) =>
      b.publishedAt.localeCompare(a.publishedAt),
    );
    return listing;
  });
}

export async function recordMarketplaceInstall(input: {
  packageKey: string;
  workspaceId: string;
  userId: string;
  version: string;
}) {
  return mutateStore((store) => {
    const listing = store.listings.find(
      (item) => item.packageKey === input.packageKey,
    );
    if (!listing) return null;
    const existing = listing.installs.find(
      (item) =>
        item.workspaceId === input.workspaceId &&
        item.userId === input.userId,
    );
    if (existing) {
      existing.version = input.version;
      existing.installedAt = new Date().toISOString();
    } else {
      listing.installs.push({
        workspaceId: input.workspaceId,
        userId: input.userId,
        version: input.version,
        installedAt: new Date().toISOString(),
      });
    }
    listing.updatedAt = new Date().toISOString();
    return listing;
  });
}

export async function recordMarketplaceReview(input: {
  packageKey: string;
  userId: string;
  displayName: string;
  rating: number;
  comment: string;
}) {
  return mutateStore((store) => {
    const listing = store.listings.find(
      (item) => item.packageKey === input.packageKey,
    );
    if (!listing) return null;
    listing.reviews = listing.reviews.filter(
      (item) => item.userId !== input.userId,
    );
    listing.reviews.unshift({
      id: `review_${crypto.randomUUID()}`,
      userId: input.userId,
      displayName: input.displayName,
      rating: Math.max(1, Math.min(5, Math.round(input.rating))),
      comment: input.comment.trim().slice(0, 1000),
      createdAt: new Date().toISOString(),
    });
    listing.reviews = listing.reviews.slice(0, 200);
    listing.updatedAt = new Date().toISOString();
    return listing;
  });
}

export async function recordMarketplaceRollback(input: {
  packageKey: string;
  fromVersion: string;
  toVersion: string;
  actorUserId: string;
}) {
  return mutateStore((store) => {
    const listing = store.listings.find(
      (item) => item.packageKey === input.packageKey,
    );
    if (!listing) return null;
    listing.rollbacks.unshift({
      ...input,
      at: new Date().toISOString(),
    });
    listing.updatedAt = new Date().toISOString();
    return listing;
  });
}

export function marketplaceRating(listing: MarketplaceListingRecord) {
  if (!listing.reviews.length) return { rating: 0, count: 0 };
  const total = listing.reviews.reduce((sum, review) => sum + review.rating, 0);
  return {
    rating: Number((total / listing.reviews.length).toFixed(2)),
    count: listing.reviews.length,
  };
}

async function marketplacePackages() {
  const db = await getDb();
  const rows = await db
    .select()
    .from(packages)
    .where(
      and(
        ne(packages.lifecycleState, "uninstalled"),
        eq(packages.enabled, true),
        inArray(packages.trustState, ["trusted", "reviewed"]),
      ),
    )
    .orderBy(desc(packages.updatedAt));
  const result: Array<{
    row: typeof packages.$inferSelect;
    manifest: XiaoLuoPackageManifest;
  }> = [];
  for (const row of rows) {
    const manifest = parseManifest(row.manifestJson);
    if (!manifest || packageAccessScope(manifest) !== "marketplace") continue;
    result.push({ row, manifest });
  }
  return result;
}

export async function listMarketplaceListings(input: {
  query?: string;
  category?: string;
  limit?: number;
} = {}) {
  const [packagesList, store] = await Promise.all([
    marketplacePackages(),
    readStore(),
  ]);
  const metadata = new Map(
    store.listings.map((listing) => [listing.packageKey, listing]),
  );
  const latest = new Map<string, (typeof packagesList)[number]>();
  for (const item of packagesList) {
    if (!latest.has(item.row.packageKey)) latest.set(item.row.packageKey, item);
  }
  const query = (input.query ?? "").trim().toLowerCase();
  const category = (input.category ?? "").trim();
  const items = [...latest.values()]
    .map(({ row, manifest }) => {
      const listing = metadata.get(row.packageKey);
      const rating = listing
        ? marketplaceRating(listing)
        : { rating: 0, count: 0 };
      const installedCount = listing?.installs.length ?? 0;
      return {
        packageKey: row.packageKey,
        packageId: row.id,
        name: row.name,
        description: row.description,
        category: listing?.category ?? marketplaceCategory(manifest),
        tags: listing?.tags ?? [],
        version: row.version,
        versions: listing?.versions.length
          ? listing.versions
          : [
              {
                version: row.version,
                packageId: row.id,
                dependencies: manifest.dependencies?.packages ?? [],
                capabilityKeys: [],
                publishedAt: dateText(row.installedAt),
              },
            ],
        dependencies: manifest.dependencies?.packages ?? [],
        permissions: manifest.permissions ?? [],
        publisher:
          listing?.publisher ?? {
            id: row.createdBy,
            username: "",
            displayName: "Open AI Agent OS",
          },
        rating: rating.rating,
        reviewCount: rating.count,
        installCount: installedCount,
        listingStatus: listing?.status ?? "listed",
        updatedAt: dateText(row.updatedAt) || listing?.updatedAt || "",
      };
    })
    .filter((item) => item.listingStatus === "listed")
    .filter((item) => (category ? item.category === category : true))
    .filter((item) =>
      query
        ? [item.packageKey, item.name, item.description, ...item.tags]
            .join(" ")
            .toLowerCase()
            .includes(query)
        : true,
    )
    .sort((left, right) => {
      if (right.installCount !== left.installCount) {
        return right.installCount - left.installCount;
      }
      return right.updatedAt.localeCompare(left.updatedAt);
    })
    .slice(0, Math.max(1, Math.min(200, input.limit ?? 50)));
  return {
    items,
    categories: [...new Set(items.map((item) => item.category))],
    total: items.length,
  };
}

export async function getMarketplaceListing(packageKey: string) {
  const [packagesList, store] = await Promise.all([
    marketplacePackages(),
    readStore(),
  ]);
  const row = packagesList.find(
    (item) => item.row.packageKey === packageKey,
  );
  if (!row) return null;
  const listing = store.listings.find(
    (item) => item.packageKey === packageKey,
  );
  const rating = listing
    ? marketplaceRating(listing)
    : { rating: 0, count: 0 };
  const db = await getDb();
  const versionRows = await db
    .select()
    .from(packageVersions)
    .where(eq(packageVersions.packageId, row.row.id))
    .orderBy(desc(packageVersions.installedAt));
  const versions = versionRows.map((version) => {
    const manifest = parseManifest(version.manifestJson);
    return {
      version: version.version,
      packageId: row.row.id,
      dependencies: manifest?.dependencies?.packages ?? [],
      integritySha256: version.integritySha256,
      signature: version.signature,
      installedAt: dateText(version.installedAt),
      current: version.version === row.row.version,
    };
  });
  return {
    packageKey,
    name: row.row.name,
    description: row.row.description,
    category: listing?.category ?? marketplaceCategory(row.manifest),
    tags: listing?.tags ?? [],
    publisher:
      listing?.publisher ?? {
        id: row.row.createdBy,
        username: "",
        displayName: "Open AI Agent OS",
      },
    currentVersion: row.row.version,
    permissions: row.manifest.permissions ?? [],
    dependencies: row.manifest.dependencies?.packages ?? [],
    capabilityKeys: [
      ...(row.manifest.contributes?.skills ?? []),
      ...(row.manifest.contributes?.agents ?? []),
      ...(row.manifest.contributes?.workflows ?? []),
      ...(row.manifest.contributes?.nodes ?? []),
    ].map((item) => item.id),
    versions,
    reviews: listing?.reviews ?? [],
    rating: rating.rating,
    reviewCount: rating.count,
    installCount: listing?.installs.length ?? 0,
    rollbacks: listing?.rollbacks ?? [],
    manifest: row.manifest,
  };
}

export async function previousMarketplaceVersion(input: {
  packageKey: string;
  workspaceId: string;
  targetVersion?: string;
}) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(packages)
    .where(
      and(
        eq(packages.packageKey, input.packageKey),
        eq(packages.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw new Error("组件不存在");
  const versions = await db
    .select()
    .from(packageVersions)
    .where(eq(packageVersions.packageId, row.id))
    .orderBy(desc(packageVersions.installedAt));
  const target = input.targetVersion
    ? versions.find((item) => item.version === input.targetVersion)
    : versions.find((item) => item.version !== row.version);
  if (!target) throw new Error("没有可回滚的历史版本");
  const manifest = parseJson<XiaoLuoPackageManifest | null>(
    target.manifestJson,
    null,
  );
  if (!manifest) throw new Error("历史版本 Manifest 损坏");
  return {
    currentVersion: row.version,
    targetVersion: target.version,
    manifest,
    packageId: row.id,
  };
}

export async function marketplaceManifestForVersion(input: {
  packageKey: string;
  version?: string;
}) {
  const db = await getDb();
  const rows = await db
    .select()
    .from(packages)
    .where(eq(packages.packageKey, input.packageKey))
    .orderBy(desc(packages.updatedAt));
  if (!rows.length) throw new Error("组件不存在");
  const versions = await db
    .select()
    .from(packageVersions)
    .orderBy(desc(packageVersions.installedAt));
  for (const row of rows) {
    const candidates = versions.filter(
      (item) => item.packageId === row.id,
    );
    const target = input.version
      ? candidates.find((item) => item.version === input.version)
      : candidates.find((item) => item.version === row.version) ??
        candidates[0];
    if (!target) continue;
    const manifest = parseJson<XiaoLuoPackageManifest | null>(
      target.manifestJson,
      null,
    );
    if (!manifest) continue;
    return {
      packageKey: input.packageKey,
      version: target.version,
      packageId: row.id,
      manifest,
      integritySha256: target.integritySha256,
      signature: target.signature,
    };
  }
  throw new Error("没有可安装的版本");
}

export async function marketplaceAnalytics() {
  const store = await readStore();
  const versions = store.listings.reduce(
    (sum, item) => sum + item.versions.length,
    0,
  );
  const installs = store.listings.reduce(
    (sum, item) => sum + item.installs.length,
    0,
  );
  const reviews = store.listings.reduce(
    (sum, item) => sum + item.reviews.length,
    0,
  );
  const ratingValues = store.listings.flatMap((item) =>
    item.reviews.map((review) => review.rating),
  );
  return {
    listings: store.listings.filter((item) => item.status === "listed").length,
    versions,
    installs,
    reviews,
    averageRating: ratingValues.length
      ? Number(
          (
            ratingValues.reduce((sum, rating) => sum + rating, 0) /
            ratingValues.length
          ).toFixed(2),
        )
      : 0,
    topInstalled: [...store.listings]
      .sort((a, b) => b.installs.length - a.installs.length)
      .slice(0, 5)
      .map((item) => ({
        packageKey: item.packageKey,
        name: item.name,
        installs: item.installs.length,
        rating: marketplaceRating(item).rating,
      })),
    recentReviews: store.listings
      .flatMap((item) =>
        item.reviews.map((review) => ({
          packageKey: item.packageKey,
          ...review,
        })),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 8),
  };
}

export async function checkMarketplaceDependencies(input: {
  packageKey: string;
  version: string;
  workspaceId: string;
}) {
  const detail = await getMarketplaceListing(input.packageKey);
  if (!detail) throw new Error("组件不存在");
  const selected =
    detail.versions.find((item) => item.version === input.version) ??
    detail.versions.find((item) => item.version === detail.currentVersion);
  if (!selected) throw new Error("版本不存在");
  const db = await getDb();
  const installedRows = await db
    .select({
      packageKey: packages.packageKey,
      version: packages.version,
      enabled: packages.enabled,
      lifecycleState: packages.lifecycleState,
    })
    .from(packages)
    .where(eq(packages.workspaceId, input.workspaceId));
  const installed = new Map(
    installedRows
      .filter(
        (item) =>
          item.enabled && item.lifecycleState !== "uninstalled",
      )
      .map((item) => [item.packageKey, item.version]),
  );
  const missing = selected.dependencies.filter(
    (dependency) => !dependency.optional && !installed.has(dependency.id),
  );
  return {
    ok: missing.length === 0,
    missing,
    installed: selected.dependencies.filter((dependency) =>
      installed.has(dependency.id),
    ),
    selectedVersion: selected.version,
  };
}

export function marketplaceStoragePath() {
  return MARKET_FILE;
}
