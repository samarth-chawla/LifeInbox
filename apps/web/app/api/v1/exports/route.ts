import { getLatestExport, requestExport } from "../../../../server/services/exports";
import { itemError, itemJson, withItemOwner } from "../items/shared";

export function GET(request: Request) {
  return withItemOwner(request, async (ownerId) => itemJson({ export: await getLatestExport(ownerId) }));
}

export function POST(request: Request) {
  return withItemOwner(request, async (ownerId) => {
    const result = await requestExport(ownerId);
    return "code" in result ? itemError(result.code, result.status) : itemJson(result, result.export.status === "ready" ? 200 : 202);
  });
}
