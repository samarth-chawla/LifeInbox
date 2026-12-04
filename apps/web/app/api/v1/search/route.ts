import { parseSearchParams } from "../../../../lib/search";
import { searchForOwner } from "../../../../server/services/search";
import { itemError, itemJson, withItemOwner } from "../items/shared";

export function GET(request: Request) {
  return withItemOwner(request, async (ownerId) => {
    const params = parseSearchParams(new URL(request.url).searchParams);
    if (!params) return itemError("INVALID_SEARCH", 400);
    return itemJson(await searchForOwner(ownerId, params));
  });
}
