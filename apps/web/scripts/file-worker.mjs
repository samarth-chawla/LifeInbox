import { fork } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { claimFileJob, finishExtractionJob } from "../server/db/processing-jobs.ts";
import { createUploadStorage, StoredFileMismatch } from "../server/uploads/storage.ts";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL for the file worker");
const storage = createUploadStorage();
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
pool.on("error", () => console.error("LifeInbox file worker lost an idle database connection"));
const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());
const once = process.argv.includes("--once");
const parser = fileURLToPath(new URL("./file-extractor.mjs", import.meta.url));
const parserEnv = Object.fromEntries(["SystemRoot", "WINDIR", "TEMP", "TMP"]
  .filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));

function runParser(bytes, mime) {
  const timeout = AbortSignal.timeout(100_000);
  return new Promise((resolve) => {
    const child = fork(parser, [], {
      env: parserEnv, execArgv: ["--conditions=react-server", "--max-old-space-size=384"],
      signal: AbortSignal.any([shutdown.signal, timeout]), killSignal: "SIGKILL",
      serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let result;
    child.once("message", (response) => { result = response; });
    child.on("error", () => { child.kill("SIGKILL"); });
    child.once("close", (code) => {
      resolve(code === 0 && result ? result : {
        code: timeout.aborted ? "FILE_EXTRACTION_TIMEOUT" : "FILE_PROCESSOR_UNAVAILABLE", transient: false,
      });
    });
    child.send({ bytes, mime }, (error) => { if (error) child.kill("SIGKILL"); });
  });
}

async function processJob(job) {
  let bytes;
  let result;
  try {
    bytes = await storage.read(job.objectKey, job.sizeBytes, AbortSignal.any([shutdown.signal, AbortSignal.timeout(20_000)]));
  } catch (error) {
    result = error instanceof StoredFileMismatch
      ? { code: "FILE_INVALID_CONTENT", transient: false }
      : { code: "FILE_STORAGE_UNAVAILABLE", transient: true };
  }
  if (shutdown.signal.aborted) return;
  if (bytes) {
    try { result = await runParser(bytes, job.mime); }
    catch { result = { code: "FILE_PROCESSOR_UNAVAILABLE", transient: false }; }
  }
  if (!shutdown.signal.aborted && await finishExtractionJob(pool, job, result)) {
    console.info("File extraction", "code" in result ? result.code : "SUCCEEDED");
  }
}

try {
  console.info("LifeInbox file extraction worker started");
  do {
    try {
      const job = await claimFileJob(pool);
      if (job) {
        await processJob(job);
        continue;
      }
    } catch {
      console.error("LifeInbox file worker database operation failed");
      if (once) process.exitCode = 1;
    }
    if (!once) await delay(2000, undefined, { signal: shutdown.signal }).catch(() => {});
  } while (!once && !shutdown.signal.aborted);
} finally {
  await pool.end();
  storage.close();
}
