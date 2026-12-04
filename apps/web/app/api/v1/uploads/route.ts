import { getUploadLimitBytes } from "../../../../server/env";
import { reserveUpload } from "../../../../server/services/uploads";
import { createUploadStorage } from "../../../../server/uploads/storage";
import { validateUpload } from "../../../../server/uploads/validation";
import { itemError, itemJson, readItemPayload, withItemOwner } from "../items/shared";

export function POST(request: Request) {
  return withItemOwner(request, async (ownerId) => {
    const payload = await readItemPayload(request);
    if (payload.error) return payload.error;
    const limit = getUploadLimitBytes();
    if (typeof payload.data.sizeBytes === "number" && payload.data.sizeBytes > limit) {
      return itemJson({ code: "FILE_TOO_LARGE", limitBytes: limit }, 413);
    }
    const file = validateUpload(payload.data, limit);
    if (!file) return itemError("INVALID_FILE_METADATA", 400);
    createUploadStorage().close();
    const result = await reserveUpload(ownerId, file);
    return "id" in result ? itemJson({ id: result.id, mime: file.mime }, result.status) : itemError(result.code, result.status);
  });
}
