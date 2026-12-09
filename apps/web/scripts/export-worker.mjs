import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { claimExport, claimExportCleanup, finishExport, finishExportCleanup } from "../server/db/exports.ts";
import { buildExportArchive } from "../server/exports/archive.ts";
import { createUploadStorage } from "../server/uploads/storage.ts";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL for the export worker");
const storage = createUploadStorage();
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
pool.on("error", () => console.error("LifeInbox export worker lost a database connection"));
const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());
const once = process.argv.includes("--once");

try {
  console.info("LifeInbox export worker started");
  do {
    let worked = false;
    try {
      const cleanup = await claimExportCleanup(pool);
      if (cleanup) {
        worked = true;
        await storage.remove(cleanup.objectKey);
        await finishExportCleanup(pool, cleanup);
      }
    } catch {
      console.error("LifeInbox export cleanup failed and will retry");
      if (once) process.exitCode = 1;
    }
    try {
      const job = await claimExport(pool);
      if (job) {
        worked = true;
        const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(8 * 60_000)]);
        let snapshotAt = null;
        try { snapshotAt = await buildExportArchive(pool, job, storage, signal); }
        catch { console.error("LifeInbox export archive generation failed"); }
        if (!shutdown.signal.aborted && await finishExport(pool, job, snapshotAt ? { snapshotAt } : { errorCode: "EXPORT_BUILD_FAILED" })) {
          console.info(snapshotAt ? "LifeInbox export ready" : job.attempt < 3 ? "LifeInbox export retry scheduled" : "LifeInbox export failed");
        }
      }
    } catch {
      console.error("LifeInbox export worker database operation failed");
      if (once) process.exitCode = 1;
    }
    if (!worked && !once) await delay(5000, undefined, { signal: shutdown.signal }).catch(() => {});
  } while (!once && !shutdown.signal.aborted);
} finally {
  await pool.end();
  storage.close();
}
