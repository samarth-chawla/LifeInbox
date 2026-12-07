import { validateMetadata } from "../../../../../../lib/ai-metadata";
import { isNoteId } from "../../../../../../lib/notes";
import { applyAiMetadata, getMetadataReview, requestAiMetadata } from "../../../../../../server/services/ai-metadata";
import { itemError, itemJson, readItemPayload, withItemOwner } from "../../shared";

type Context = { params: Promise<{ id: string }> };

export function GET(request: Request, { params }: Context) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_ITEM_ID", 400);
    const review = await getMetadataReview(ownerId, id);
    return review ? itemJson(review) : itemError("ITEM_NOT_FOUND", 404);
  });
}

export function POST(request: Request, { params }: Context) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_ITEM_ID", 400);
    const error = await requestAiMetadata(ownerId, id);
    if (error) return itemError(error.code, error.status);
    const review = await getMetadataReview(ownerId, id);
    return review ? itemJson(review, 202) : itemError("ITEM_NOT_FOUND", 404);
  });
}

export function PATCH(request: Request, { params }: Context) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_ITEM_ID", 400);
    const payload = await readItemPayload(request);
    if (payload.error) return payload.error;
    const { requestId, ...fields } = payload.data;
    const metadata = validateMetadata(fields, true);
    if (typeof requestId !== "string" || !isNoteId(requestId) || !metadata) return itemError("INVALID_METADATA", 400);
    const error = await applyAiMetadata(ownerId, id, requestId, metadata);
    if (error) return itemError(error.code, error.status);
    const review = await getMetadataReview(ownerId, id);
    return review ? itemJson(review) : itemError("ITEM_NOT_FOUND", 404);
  });
}
