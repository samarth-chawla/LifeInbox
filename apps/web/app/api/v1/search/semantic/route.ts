import { parseSearchParams } from "../../../../../lib/search";
import { searchSemantically } from "../../../../../server/services/semantic-search";
import { itemError, itemJson, readItemPayload, withItemOwner } from "../../items/shared";

export function POST(request: Request) {
  return withItemOwner(request, async (ownerId) => {
    const payload = await readItemPayload(request);
    if (payload.error) return payload.error;
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(payload.data)) {
      if (typeof value !== "string" && !(name === "page" && Number.isInteger(value))) return itemError("INVALID_SEARCH", 400);
      query.set(name, String(value));
    }
    const params = parseSearchParams(query);
    if (!params?.q) return itemError("INVALID_SEARCH", 400);
    const result = await searchSemantically(ownerId, params);
    return "results" in result ? itemJson(result.results) : itemError(result.code, result.status);
  });
}
