/**
 * L5 工厂发布签名：用可信发布者的 ECDSA P-256 私钥签 Manifest。
 *
 * 私钥只从服务端环境读取，不进入 Package、审计或前端。
 * 签名前确认 key 已登记、发布者已批准、指纹与私钥匹配。
 */

import {
  createPrivateKey,
  createPublicKey,
  createSign,
} from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../db";
import { publisherKeys, trustedPublishers } from "../../db/schema";
import { publisherKeyFingerprint } from "./package-trust";

export interface FactoryPackageSignature {
  algorithm: "ECDSA-P256-SHA256";
  keyId: string;
  digest: string;
  signature: string;
  publisherId: string;
  publisherSlug: string;
  publisherName: string;
  fingerprintSha256: string;
  signedAt: string;
}

function signingPrivateKey() {
  const value = process.env.FACTORY_PUBLISHER_PRIVATE_KEY_PEM?.replace(
    /\\n/g,
    "\n",
  )?.trim();
  if (!value) {
    throw new Error(
      "缺少 FACTORY_PUBLISHER_PRIVATE_KEY_PEM，工厂不能以可信发布者身份签名",
    );
  }
  return value;
}

function signingKeyId() {
  const value = process.env.FACTORY_PUBLISHER_KEY_ID?.trim();
  if (!value) {
    throw new Error("缺少 FACTORY_PUBLISHER_KEY_ID");
  }
  return value;
}

export async function signFactoryManifest(input: {
  manifestJson: string;
  integritySha256: string;
}): Promise<FactoryPackageSignature> {
  const keyId = signingKeyId();
  const privateKey = createPrivateKey(signingPrivateKey());
  if (privateKey.asymmetricKeyType !== "ec") {
    throw new Error("工厂发布私钥必须是 ECDSA P-256");
  }
  if (
    privateKey.asymmetricKeyDetails?.namedCurve &&
    privateKey.asymmetricKeyDetails.namedCurve !== "prime256v1"
  ) {
    throw new Error("工厂发布私钥必须使用 prime256v1");
  }
  const publicKeyPem = createPublicKey(privateKey)
    .export({ type: "spki", format: "pem" })
    .toString();
  const fingerprintSha256 = publisherKeyFingerprint(publicKeyPem);

  const db = await getDb();
  const [identity] = await db
    .select({
      keyId: publisherKeys.id,
      keyStatus: publisherKeys.status,
      fingerprint: publisherKeys.fingerprintSha256,
      expiresAt: publisherKeys.expiresAt,
      publisherId: trustedPublishers.id,
      publisherSlug: trustedPublishers.slug,
      publisherName: trustedPublishers.displayName,
      publisherStatus: trustedPublishers.status,
    })
    .from(publisherKeys)
    .innerJoin(
      trustedPublishers,
      eq(trustedPublishers.id, publisherKeys.publisherId),
    )
    .where(and(eq(publisherKeys.id, keyId)))
    .limit(1);
  if (!identity) throw new Error(`发布者密钥 ${keyId} 未登记`);
  if (identity.keyStatus !== "active") {
    throw new Error(`发布者密钥 ${keyId} 不是 active 状态`);
  }
  if (identity.publisherStatus !== "approved") {
    throw new Error(`发布者 ${identity.publisherSlug} 未通过审核`);
  }
  if (
    identity.expiresAt &&
    new Date(identity.expiresAt).getTime() <= Date.now()
  ) {
    throw new Error(`发布者密钥 ${keyId} 已过期`);
  }
  if (identity.fingerprint !== fingerprintSha256) {
    throw new Error("工厂私钥与登记公钥指纹不一致");
  }

  const signature = createSign("sha256")
    .update(input.manifestJson, "utf8")
    .end()
    .sign(privateKey)
    .toString("base64");

  return {
    algorithm: "ECDSA-P256-SHA256",
    keyId,
    digest: input.integritySha256,
    signature,
    publisherId: identity.publisherId,
    publisherSlug: identity.publisherSlug,
    publisherName: identity.publisherName,
    fingerprintSha256,
    signedAt: new Date().toISOString(),
  };
}
