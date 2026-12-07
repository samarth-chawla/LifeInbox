import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { claimEmbeddingJob, enqueueEmbeddingBatch, finishEmbeddingJob, readSemanticEnabled } from "../server/db/embeddings.ts";
import { splitEmbeddingSource } from "../server/embeddings/model.ts";
import { embedLocally, prepareLocalEmbeddings } from "../server/embeddings/provider.ts";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL for the embedding worker");
try {
  await prepareLocalEmbeddings();
} catch {
  console.error("Local embedding model unavailable. Run npm run model:semantic first.");
  process.exit(1);
}
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
pool.on("error", () => console.error("LifeInbox embedding worker lost an idle database connection"));
const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());
const once = process.argv.includes("--once");

async function processJob(job) {
  if (shutdown.signal.aborted || !await readSemanticEnabled(pool, job.ownerId)) return;
  let chunks = null;
  try {
    const sections = splitEmbeddingSource(job.sourceText);
    const vectors = await embedLocally(sections);
    if (sections.length && vectors.length === sections.length) {
      chunks = sections.map((text, i) => ({ text, values: vectors[i] }));
    }
  } catch {
    console.error("Local embedding inference unavailable");
    if (once) process.exitCode = 1;
  }
  if (!shutdown.signal.aborted && await finishEmbeddingJob(pool, job, chunks)) {
    console.info(chunks ? "LifeInbox item indexed" : "LifeInbox embedding job did not complete");
  }
}

try {
  console.info("LifeInbox embedding worker started");
  do {
    try {
      let job = await claimEmbeddingJob(pool);
      if (!job) {
        await enqueueEmbeddingBatch(pool);
        job = await claimEmbeddingJob(pool);
      }
      if (job) {
        await processJob(job);
        continue;
      }
    } catch {
      console.error("LifeInbox embedding worker database operation failed");
      if (once) process.exitCode = 1;
    }
    if (!once) await delay(5000, undefined, { signal: shutdown.signal }).catch(() => {});
  } while (!once && !shutdown.signal.aborted);
} finally {
  await pool.end();
}
