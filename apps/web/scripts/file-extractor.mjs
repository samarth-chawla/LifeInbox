import { maxSupportedUploadBytes } from "../lib/uploads.ts";
import { extractFile, FileExtractionError } from "../server/uploads/extract.ts";

process.once("message", async ({ bytes, mime }) => {
  let result;
  try {
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > maxSupportedUploadBytes || typeof mime !== "string") {
      throw new FileExtractionError("FILE_INVALID_CONTENT");
    }
    result = { text: await extractFile(bytes, mime), title: null, description: null };
  } catch (error) {
    result = { code: error instanceof FileExtractionError ? error.code : "FILE_PROCESSOR_UNAVAILABLE", transient: false };
  }
  process.send(result, () => process.disconnect());
});
