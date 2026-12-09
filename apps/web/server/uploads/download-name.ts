import "server-only";

export function safeDownloadName(name: string) {
  let result = name.normalize("NFC").replace(/[<>:"/\\|?*\p{C}]/gu, "_").replace(/^[. ]+|[. ]+$/g, "");
  if (!result) return "file";
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(result)) result = "_" + result;
  if (Buffer.byteLength(result) <= 200) return result;

  const extension = result.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? "";
  let prefix = "";
  for (const character of result.slice(0, result.length - extension.length)) {
    if (Buffer.byteLength(prefix + character + extension) > 200) break;
    prefix += character;
  }
  return prefix + extension;
}

export function downloadDisposition(filename: string) {
  const name = safeDownloadName(filename);
  const fallback = name.replace(/[^\x20-\x7e]|%/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (character) =>
    "%" + character.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
