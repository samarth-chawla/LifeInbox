import { isNoteId } from "../../../../../../lib/notes";
import { retryLink } from "../../../../../../server/services/saved-links";
import { retryFile } from "../../../../../../server/services/uploads";
import { itemError, itemJson, withItemOwner } from "../../shared";

export function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_ITEM_ID", 400);
    const link = await retryLink(ownerId, id);
    const result = "code" in link && link.status === 404 ? await retryFile(ownerId, id) : link;
    return "item" in result ? itemJson({ item: result.item }, result.status) : itemError(result.code, result.status);
  });
}
