import type { CaptureKind } from "@lifeinbox/types";
import { noteLimits } from "./notes.ts";

export const metadataLimits = { title: noteLimits.title, summary: 600, tags: 5, tag: noteLimits.tag } as const;
export type MetadataProvider = "groq" | "openai";

export type MetadataFields = { title: string; summary: string; tags: string[] };
export type MetadataApproval = Omit<MetadataFields, "title"> & { title: string | null };
export type MetadataReview = {
  item: { id: string; kind: CaptureKind; title: string; summary: string | null; tags: string[] };
  enabled: boolean;
  available: boolean;
  canEdit: boolean;
  sourceReady: boolean;
  job: { requestId: string; status: "queued" | "running" | "ready" | "failed" | "applied";
    draft: MetadataFields | null; errorCode: string | null } | null;
};

function validateText(value: unknown, length: number) {
  if (typeof value !== "string" || value.length > length || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) return null;
  return value.trim() || null;
}

export function validateMetadata(value: unknown): MetadataFields | null;
export function validateMetadata(value: unknown, allowNullTitle: true): MetadataApproval | null;
export function validateMetadata(value: unknown, allowNullTitle = false): MetadataApproval | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).length !== 3) return null;
  const title = validateText(fields.title, metadataLimits.title);
  const summary = validateText(fields.summary, metadataLimits.summary);
  if ((!title && !(allowNullTitle && fields.title === null)) || !summary ||
      !Array.isArray(fields.tags) || fields.tags.length > metadataLimits.tags) return null;
  const tags: string[] = [];
  for (const input of fields.tags) {
    const tag = validateText(input, metadataLimits.tag);
    if (!tag || tag.includes(",")) return null;
    tags.push(tag);
  }
  return { title, summary, tags: [...new Set(tags)] };
}
