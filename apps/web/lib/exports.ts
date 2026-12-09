export type AccountExport = {
  id: string;
  status: "queued" | "running" | "ready" | "failed" | "expired";
  createdAt: string;
  snapshotAt: string | null;
  expiresAt: string | null;
  errorCode: string | null;
};
