import "server-only";
import { fileTypeFromBuffer } from "file-type";
import { uploadFormats } from "../../lib/uploads.ts";

export function validateUpload(input: Record<string, unknown>, limit: number) {
  const { filename, title, mime, sizeBytes } = input;
  if (Object.keys(input).some((key) => !["filename", "title", "mime", "sizeBytes"].includes(key)) ||
      typeof filename !== "string" || typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) ||
      sizeBytes <= 0 || sizeBytes > limit || (title !== undefined && typeof title !== "string") ||
      (mime !== undefined && typeof mime !== "string")) return null;

  const name = filename.trim().normalize("NFC");
  if (!name || name.length > 200 || name.startsWith(".") || /[/\\\p{Cc}\p{Cf}]/u.test(name)) return null;
  const extension = name.includes(".") ? name.split(".").at(-1)!.toLowerCase() : "";
  if (!Object.hasOwn(uploadFormats, extension)) return null;
  const format = uploadFormats[extension as keyof typeof uploadFormats];
  if (mime && mime !== "application/octet-stream" && mime !== format.mime) return null;

  const label = title?.trim() || name;
  if (label.length > 200 || /[\p{Cc}\p{Cf}]/u.test(label)) return null;
  return { filename: name, title: label, ...format, sizeBytes };
}

export async function matchesFileSignature(bytes: Uint8Array, mime: string) {
  try {
    if (mime === "text/plain") {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return Boolean(text.trim()) && !/[^\P{Cc}\t\n\r]/u.test(text);
    }
    return (await fileTypeFromBuffer(bytes))?.mime === mime;
  } catch {
    return false;
  }
}
