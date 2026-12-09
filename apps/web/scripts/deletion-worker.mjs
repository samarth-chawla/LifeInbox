import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { createAuthDeletion } from "../server/auth-deletion.ts";
import { claimAccountDeletion, deletionIdentities, finishAccountDeletion, nextDeletionObject, releaseDeletion, retryFailedDeletions } from "../server/db/account-deletion.ts";
import { createUploadStorage } from "../server/uploads/storage.ts";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL for the deletion worker");
const storage = createUploadStorage();
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
const deleteIdentity = createAuthDeletion(pool);
const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());
pool.on("error", () => console.error("LifeInbox deletion worker lost a database connection"));
const once = process.argv.includes("--once");

try {
  if (process.argv.includes("--retry-failed")) {
    const { rowCount } = await retryFailedDeletions(pool);
    console.info(`LifeInbox moved ${rowCount ?? 0} failed account deletion jobs back to the queue`);
  }
  console.info("LifeInbox deletion worker started");
  do {
    try {
      const job = await claimAccountDeletion(pool);
      if (job) {
        try {
          const object = await nextDeletionObject(pool, job);
          if (!object) {
            const identities = await deletionIdentities(pool, job);
            for (const identity of identities) await deleteIdentity(identity.subject);
            if (await finishAccountDeletion(pool, job)) console.info("LifeInbox account deletion complete");
          } else if (!object.due) {
            await releaseDeletion(pool, job, { dueAt: object.dueAt });
          } else {
            await storage.remove(object.objectKey);
            await releaseDeletion(pool, job, { objectKey: object.objectKey });
          }
        } catch {
          if (await releaseDeletion(pool, job, { failed: true })) {
            console.error(job.failures === 4 ? "LifeInbox account deletion needs attention" : "LifeInbox account deletion will retry");
          }
          if (once) process.exitCode = 1;
        }
        continue;
      }
    } catch {
      console.error("LifeInbox deletion worker database operation failed");
      if (once) process.exitCode = 1;
    }
    if (!once) await delay(5000, undefined, { signal: shutdown.signal }).catch(() => {});
  } while (!once && !shutdown.signal.aborted);
} finally {
  await pool.end();
  storage.close();
}
