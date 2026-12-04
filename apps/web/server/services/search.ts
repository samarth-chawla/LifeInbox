import "server-only";
import { hasSearchFilters, type SearchParams } from "../../lib/search.ts";
import { getPool } from "../db/pool.ts";
import { searchSavedItems } from "../db/search.ts";
import { withTransaction } from "../db/transaction.ts";

export async function searchForOwner(ownerId: string, params: SearchParams) {
  if (!hasSearchFilters(params)) return { items: [], page: params.page, hasMore: false };
  return withTransaction(getPool(), async (db) => {
    await db.query("SET LOCAL statement_timeout = '2500ms'");
    return searchSavedItems(db, ownerId, params);
  });
}
