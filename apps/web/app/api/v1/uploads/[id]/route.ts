import { isNoteId } from "../../../../../lib/notes";
import { getUploadLimitBytes } from "../../../../../server/env";
import { beginUpload, failUploadWrite, getUpload, storeUpload } from "../../../../../server/services/uploads";
import { createUploadStorage } from "../../../../../server/uploads/storage";
import { itemError, itemHeaders, withItemOwner } from "../../items/shared";

export function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withItemOwner(request, async (ownerId) => {
    const { id } = await params;
    if (!isNoteId(id)) return itemError("INVALID_ITEM_ID", 400);
    const upload = await getUpload(ownerId, id);
    if (!upload) return itemError("UPLOAD_NOT_FOUND", 404);
    if (upload.state === "stored" || upload.state === "complete") return new Response(null, { status: 204, headers: itemHeaders });
    if (upload.expired || upload.state !== "reserved") return itemError("UPLOAD_NOT_AVAILABLE", 409);
    if (!request.body || request.headers.get("content-type") !== upload.mime) return itemError("INVALID_FILE_CONTENT", 400);
    const length = request.headers.get("content-length");
    if (upload.sizeBytes > getUploadLimitBytes() || (length !== null && Number(length) !== upload.sizeBytes)) {
      return itemError("INVALID_FILE_SIZE", 413);
    }

    const claimed = await beginUpload(ownerId, id);
    if ("code" in claimed) return itemError(claimed.code, claimed.status);
    const reader = request.body.getReader();
    const timeout = AbortSignal.timeout(30_000);
    const cancel = () => { void reader.cancel().catch(() => {}); };
    timeout.addEventListener("abort", cancel, { once: true });
    request.signal.addEventListener("abort", cancel, { once: true });
    const bytes = Buffer.alloc(upload.sizeBytes);
    let offset = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (chunk.value.length > bytes.length - offset) {
          cancel();
          await failUploadWrite(ownerId, id, false);
          return itemError("INVALID_FILE_SIZE", 413);
        }
        bytes.set(chunk.value, offset);
        offset += chunk.value.length;
      }
      if (timeout.aborted || request.signal.aborted || offset !== bytes.length) {
        await failUploadWrite(ownerId, id, false);
        return itemError("INVALID_FILE_SIZE", 400);
      }
    } catch {
      await failUploadWrite(ownerId, id, false);
      return itemError("INVALID_FILE_CONTENT", 400);
    } finally {
      timeout.removeEventListener("abort", cancel);
      request.signal.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
    const storage = createUploadStorage();
    try {
      const result = await storeUpload(ownerId, claimed.reservation, bytes, storage);
      return "code" in result ? itemError(result.code, result.status) : new Response(null, { status: 204, headers: itemHeaders });
    } finally {
      storage.close();
    }
  });
}
