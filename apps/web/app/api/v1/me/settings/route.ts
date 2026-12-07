import { getSemanticStatus, updateSemanticSetting } from "../../../../../server/services/semantic-search";
import { getAiMetadataSettings, updateAiMetadataConsent } from "../../../../../server/services/ai-metadata";
import { readMetadataConfig } from "../../../../../server/metadata/config";
import { itemError, itemJson, readItemPayload, withItemOwner } from "../../items/shared";

export function GET(request: Request) {
  return withItemOwner(request, async (ownerId) => itemJson(await readSettings(ownerId)));
}

async function readSettings(ownerId: string) {
  const [semanticSearch, ai] = await Promise.all([getSemanticStatus(ownerId), getAiMetadataSettings(ownerId)]);
  return { semanticSearch, ...ai };
}

export function PATCH(request: Request) {
  return withItemOwner(request, async (ownerId) => {
    const payload = await readItemPayload(request);
    if (payload.error) return payload.error;
    const { semanticSearchEnabled, externalAiEnabled, aiMetadataProvider } = payload.data;
    const fieldCount = Object.keys(payload.data).length;
    if (typeof semanticSearchEnabled === "boolean" && fieldCount === 1) {
      if (!await updateSemanticSetting(ownerId, semanticSearchEnabled)) return itemError("ACCOUNT_UNAVAILABLE", 403);
    } else if (externalAiEnabled === false && fieldCount === 1) {
      if (!await updateAiMetadataConsent(ownerId, null)) return itemError("ACCOUNT_UNAVAILABLE", 403);
    } else if (externalAiEnabled === true && fieldCount === 2 && typeof aiMetadataProvider === "string") {
      const provider = readMetadataConfig()?.provider;
      if (!provider) return itemError("AI_UNAVAILABLE", 503);
      if (provider !== aiMetadataProvider) return itemError("AI_PROVIDER_CHANGED", 409);
      if (!await updateAiMetadataConsent(ownerId, provider)) return itemError("ACCOUNT_UNAVAILABLE", 403);
    } else return itemError("INVALID_SETTINGS", 400);
    return itemJson(await readSettings(ownerId));
  });
}
