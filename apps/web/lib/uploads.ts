export const uploadFormats = {
  jpg: { kind: "image", mime: "image/jpeg" },
  jpeg: { kind: "image", mime: "image/jpeg" },
  png: { kind: "image", mime: "image/png" },
  webp: { kind: "image", mime: "image/webp" },
  pdf: { kind: "pdf", mime: "application/pdf" },
  txt: { kind: "document", mime: "text/plain" },
} as const;

export type UploadFormat = typeof uploadFormats[keyof typeof uploadFormats];
export const defaultUploadBytes = 4 * 1024 * 1024;
export const maxSupportedUploadBytes = 20 * 1024 * 1024;

export type SavedFile = {
  id: string;
  title: string;
  filename: string;
  kind: UploadFormat["kind"];
  mime: string;
  sizeBytes: number;
  createdAt: string;
  status: "queued" | "running" | "succeeded" | "failed";
  errorCode: string | null;
  canRetry: boolean;
  textPreview: string | null;
};

export function formatUploadBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}
