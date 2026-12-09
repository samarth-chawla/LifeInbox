import "server-only";
import { isAPIError } from "better-auth/api";
import { getAuth } from "../auth";
import { countDeletionAttempt, enqueueAccountDeletion } from "../db/account-deletion.ts";
import { getPool } from "../db/pool";

export async function requestAccountDeletion(ownerId: string, headers: Headers, password: string) {
  const pool = getPool();
  if (!await countDeletionAttempt(pool, ownerId)) return { code: "DELETION_RATE_LIMIT", status: 429 } as const;
  const auth = getAuth();
  try {
    await auth.api.verifyPassword({ headers, body: { password } });
  } catch (error) {
    if (isAPIError(error) && error.body?.code === "INVALID_PASSWORD") return { code: "INVALID_PASSWORD", status: 400 } as const;
    if (isAPIError(error) && error.statusCode === 401) return { code: "UNAUTHENTICATED", status: 401 } as const;
    throw error;
  }

  if (!await enqueueAccountDeletion(pool, ownerId)) return { code: "ACCOUNT_UNAVAILABLE", status: 403 } as const;
  const signedOut = await auth.api.signOut({ headers, returnHeaders: true }).catch(() => null);
  return { cookies: signedOut?.headers.getSetCookie() ?? [] } as const;
}
