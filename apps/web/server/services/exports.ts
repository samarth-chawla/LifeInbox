import "server-only";
import type { AccountExport } from "../../lib/exports.ts";
import { enqueueExport, lockActiveOwner, readExport, readLatestExport } from "../db/exports.ts";
import { getPool } from "../db/pool.ts";
import { withTransaction } from "../db/transaction.ts";

export function getLatestExport(ownerId: string) {
  return readLatestExport(getPool(), ownerId);
}

export function getExport(ownerId: string, id: string) {
  return readExport(getPool(), ownerId, id);
}

export function requestExport(ownerId: string) {
  return withTransaction<{ export: AccountExport } | { code: string; status: number }>(getPool(), async (db) => {
    if (!await lockActiveOwner(db, ownerId)) return { code: "ACCOUNT_UNAVAILABLE", status: 403 } as const;
    const accountExport = await enqueueExport(db, ownerId);
    return accountExport ? { export: accountExport } as const : { code: "EXPORT_RATE_LIMIT", status: 429 } as const;
  });
}
