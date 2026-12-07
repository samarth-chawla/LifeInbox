import "server-only";
import type { MetadataApproval, MetadataProvider, MetadataReview } from "../../lib/ai-metadata.ts";
import { noteLimits } from "../../lib/notes.ts";
import { acceptAiMetadataDraft, enqueueAiMetadata, readAiMetadataConsent, readMetadataReview, updateApprovedMetadata,
  writeAiMetadataConsent } from "../db/ai-metadata.ts";
import { getPool } from "../db/pool.ts";
import { listItemTags, replaceItemTags } from "../db/tags.ts";
import { readMetadataConfig } from "../metadata/config.ts";
import { readAccountTrial, withTrialCreation } from "./trials.ts";

export async function getAiMetadataSettings(ownerId: string) {
  const aiMetadataProvider = readMetadataConfig()?.provider ?? null;
  const aiMetadataConsentProvider = await readAiMetadataConsent(getPool(), ownerId);
  return { externalAiEnabled: aiMetadataProvider !== null && aiMetadataProvider === aiMetadataConsentProvider,
    aiMetadataAvailable: aiMetadataProvider !== null, aiMetadataProvider, aiMetadataConsentProvider };
}

export function updateAiMetadataConsent(ownerId: string, provider: MetadataProvider | null) {
  return writeAiMetadataConsent(getPool(), ownerId, provider);
}

export async function getMetadataReview(ownerId: string, itemId: string): Promise<MetadataReview | null> {
  const db = getPool();
  const target = readMetadataConfig();
  const review = await readMetadataReview(db, ownerId, itemId, target);
  if (!review) return null;
  const [consent, account] = await Promise.all([readAiMetadataConsent(db, ownerId), readAccountTrial(db, ownerId)]);
  const enabled = target !== null && target.provider === consent;
  return { ...review, job: enabled || review.job?.status === "applied" ? review.job : null, enabled,
    available: target !== null, canEdit: account?.trial.status === "active" };
}

export async function requestAiMetadata(ownerId: string, itemId: string) {
  const result = await withTrialCreation(getPool(), ownerId, async (db) => {
    const target = readMetadataConfig();
    if (!await readMetadataReview(db, ownerId, itemId, target)) return { code: "ITEM_NOT_FOUND", status: 404 } as const;
    if (!target) return { code: "AI_UNAVAILABLE", status: 503 } as const;
    if (await readAiMetadataConsent(db, ownerId) !== target.provider) return { code: "AI_DISABLED", status: 403 } as const;
    const code = await enqueueAiMetadata(db, ownerId, itemId, target);
    return code ? { code, status: code === "AI_DAILY_LIMIT" ? 429 : 409 } as const : null;
  });
  return result.allowed ? result.value : { code: result.reason, status: 403 } as const;
}

export async function applyAiMetadata(ownerId: string, itemId: string, requestId: string, fields: MetadataApproval) {
  const result = await withTrialCreation(getPool(), ownerId, async (db) => {
    const target = readMetadataConfig();
    const review = await readMetadataReview(db, ownerId, itemId, target);
    if (!review) return { code: "ITEM_NOT_FOUND", status: 404 } as const;
    if (!target || await readAiMetadataConsent(db, ownerId) !== target.provider) return { code: "AI_DISABLED", status: 403 } as const;
    if (review.job?.requestId !== requestId || review.job.status !== "ready") return { code: "AI_STALE_DRAFT", status: 409 } as const;
    const tags = [...new Set([...(await listItemTags(db, ownerId, itemId)).map(({ name }) => name), ...fields.tags])];
    if (tags.length > noteLimits.tags) return { code: "AI_TAG_LIMIT", status: 409 } as const;
    if (!await acceptAiMetadataDraft(db, ownerId, itemId, requestId)) return { code: "AI_STALE_DRAFT", status: 409 } as const;
    await updateApprovedMetadata(db, ownerId, itemId, fields);
    await replaceItemTags(db, ownerId, itemId, tags);
    return null;
  });
  return result.allowed ? result.value : { code: result.reason, status: 403 } as const;
}
