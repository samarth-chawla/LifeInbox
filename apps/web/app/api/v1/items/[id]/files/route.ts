import { isNoteId } from "../../../../../../lib/notes";
import { deleteUpload, getFile } from "../../../../../../server/services/uploads";
import { itemError, itemHeaders, itemJson, withItemOwner } from "../../shared";

type Context = { params: Promise<{ id: string }> };

export function GET(request: Request, { params }: Context) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_ITEM_ID", 400);
    const file = await getFile(ownerId, id);
    return file ? itemJson({ files: [file] }) : itemError("ITEM_NOT_FOUND", 404);
  });
}

export function DELETE(request: Request, { params }: Context) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_ITEM_ID", 400);
    const result = await deleteUpload(ownerId, id);
    return "code" in result ? itemError(result.code, result.status) : new Response(null, { status: 202, headers: itemHeaders });
  });
}
