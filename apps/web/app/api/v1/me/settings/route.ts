import { getSemanticStatus, updateSemanticSetting } from "../../../../../server/services/semantic-search";
import { itemError, itemJson, readItemPayload, withItemOwner } from "../../items/shared";

export function GET(request: Request) {
  return withItemOwner(request, async (ownerId) => itemJson({ semanticSearch: await getSemanticStatus(ownerId) }));
}

export function PATCH(request: Request) {
  return withItemOwner(request, async (ownerId) => {
    const payload = await readItemPayload(request);
    if (payload.error) return payload.error;
    const { semanticSearchEnabled } = payload.data;
    if (Object.keys(payload.data).length !== 1 || typeof semanticSearchEnabled !== "boolean") {
      return itemError("INVALID_SETTINGS", 400);
    }
    if (!await updateSemanticSetting(ownerId, semanticSearchEnabled)) return itemError("ACCOUNT_UNAVAILABLE", 403);
    return itemJson({ semanticSearch: await getSemanticStatus(ownerId) });
  });
}
