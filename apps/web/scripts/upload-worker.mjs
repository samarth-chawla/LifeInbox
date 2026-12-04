import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { reconcileUpload } from "../server/uploads/cleanup.ts";
import { createUploadStorage } from "../server/uploads/storage.ts";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL for the upload worker");
const storage = createUploadStorage();
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());
pool.on("error", () => console.error("LifeInbox upload worker lost a database connection"));
const once = process.argv.includes("--once");

try {
  console.info("LifeInbox upload cleanup worker started");
  do {
    try {
      if (await reconcileUpload(pool, storage.remove)) continue;
    } catch {
      console.error("LifeInbox upload cleanup failed and will retry");
      if (once) process.exitCode = 1;
    }
    if (!once) await delay(5000, undefined, { signal: shutdown.signal }).catch(() => {});
  } while (!once && !shutdown.signal.aborted);
} finally {
  await pool.end();
  storage.close();
}
