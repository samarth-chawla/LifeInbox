import { isNoteId } from "../../../../../../lib/notes";
import { getOriginalDownload } from "../../../../../../server/services/downloads";
import { itemError, itemHeaders, withItemOwner } from "../../../items/shared";

export function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_ITEM_ID", 400);
    const url = await getOriginalDownload(ownerId, id);
    return url
      ? new Response(null, { status: 303, headers: { ...itemHeaders, Location: url, "Referrer-Policy": "no-referrer" } })
      : itemError("FILE_NOT_FOUND", 404);
  });
}
