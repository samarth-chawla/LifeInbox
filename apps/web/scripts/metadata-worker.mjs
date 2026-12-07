import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { claimAiMetadata, finishAiMetadata, startAiMetadataDispatch } from "../server/db/ai-metadata.ts";
import { readMetadataConfig } from "../server/metadata/config.ts";
import { requestMetadata } from "../server/metadata/provider.ts";

const config = readMetadataConfig();
if (!process.env.DATABASE_URL || !config) throw new Error("Set DATABASE_URL, LLM_PROVIDER and LLM_API_KEY for the metadata worker");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
pool.on("error", () => console.error("LifeInbox metadata worker lost a database connection"));
const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());
const once = process.argv.includes("--once");
let lastDatabaseError;

try {
  console.info(`LifeInbox metadata worker started (${config.provider})`);
  do {
    let operation = "claim";
    try {
      const job = await claimAiMetadata(pool, config);
      if (job) {
        operation = "dispatch";
        const dispatch = await startAiMetadataDispatch(pool, job, (input, markDispatched) => requestMetadata(config, input,
          AbortSignal.any([shutdown.signal, AbortSignal.timeout(30000)]),
          (url, options) => {
            const response = fetch(url, options);
            markDispatched();
            return response;
          }));
        const output = dispatch ? await dispatch.pending : { code: "AI_SOURCE_CHANGED", retryable: false };
        operation = "complete";
        if (!shutdown.signal.aborted && await finishAiMetadata(pool, job, output)) {
          if ("data" in output) console.info("LifeInbox metadata draft ready");
          else {
            const action = output.retryable && job.attempt < 3 ? "retry scheduled" : "suggestion failed";
            console.info(`LifeInbox metadata ${action} (${output.code})`);
          }
        }
      }
      lastDatabaseError = undefined;
      if (job) continue;
    } catch (error) {
      const rawCode = error?.code;
      const code = typeof rawCode === "string" && /^(?:[0-9A-Z]{5}|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(rawCode)
        ? rawCode : "unavailable";
      const failure = `${operation}: ${code}`;
      if (lastDatabaseError !== failure) console.error(`LifeInbox metadata worker database operation failed (${failure})`);
      lastDatabaseError = failure;
      const missingSchema = code === "42703" || code === "42P01";
      if (missingSchema || once) {
        if (missingSchema) console.error("Run npm run db:migrate before restarting the metadata worker.");
        process.exitCode = 1;
        break;
      }
    }
    if (!once) await delay(3000, undefined, { signal: shutdown.signal }).catch(() => {});
  } while (!once && !shutdown.signal.aborted);
} finally {
  await pool.end();
}
