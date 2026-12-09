import { isNoteId } from "../../../../../../lib/notes";
import { getExportDownload } from "../../../../../../server/services/downloads";
import { itemError, itemHeaders, withItemOwner } from "../../../items/shared";

export function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_EXPORT_ID", 400);
    const result = await getExportDownload(ownerId, id);
    return "code" in result ? itemError(result.code, result.status) : new Response(null, {
      status: 303, headers: { ...itemHeaders, Location: result.url, "Referrer-Policy": "no-referrer" },
    });
  });
}
