import { isNoteId } from "../../../../../lib/notes";
import { getExport } from "../../../../../server/services/exports";
import { itemError, itemJson, withItemOwner } from "../../items/shared";

export function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_EXPORT_ID", 400);
    const accountExport = await getExport(ownerId, id);
    return accountExport ? itemJson({ export: accountExport }) : itemError("EXPORT_NOT_FOUND", 404);
  });
}
