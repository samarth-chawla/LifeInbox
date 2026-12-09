import "server-only";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Pool } from "pg";
import { ZipFile } from "yazl";
import { hasExportLease, type ExportJob } from "../db/exports.ts";
import { withTransaction } from "../db/transaction.ts";
import { safeDownloadName } from "../uploads/download-name.ts";
import type { createUploadStorage } from "../uploads/storage.ts";

type Original = { objectKey: string; sizeBytes: number; path: string };
type ExportStorage = Pick<ReturnType<typeof createUploadStorage>, "read" | "putArchive">;

async function* jsonArray<Row extends { id: string }>(
  readPage: (after: string | null) => Promise<Row[]>,
  serialize: (row: Row) => object,
  signal: AbortSignal,
) {
  yield "[";
  let cursor: string | null = null;
  while (true) {
    signal.throwIfAborted();
    const rows = await readPage(cursor);
    if (!rows.length) break;
    for (const row of rows) {
      yield (cursor ? ",\n" : "\n") + JSON.stringify(serialize(row));
      cursor = row.id;
    }
  }
  yield "\n]\n";
}

function writeSnapshot(pool: Pool, job: ExportJob, directory: string, signal: AbortSignal) {
  return withTransaction(pool, async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    if (!await hasExportLease(db, job)) return null;
    const { rows: [header] } = await db.query<{ snapshotAt: Date; settings: object }>(
      `SELECT transaction_timestamp() AS "snapshotAt", jsonb_build_object(
         'externalAiEnabled', coalesce(s.external_ai_enabled AND s.ai_metadata_consent_provider IS NOT NULL, false),
         'aiMetadataConsentProvider', CASE WHEN s.external_ai_enabled THEN s.ai_metadata_consent_provider END,
         'semanticSearchEnabled', coalesce(s.semantic_search_enabled, false)
       ) AS settings FROM lifeinbox.owners o LEFT JOIN lifeinbox.owner_settings s ON s.owner_id = o.id
       WHERE o.id = $1 AND o.active`, [job.ownerId],
    );
    const originals: Original[] = [];
    const items = jsonArray(async (after) => (await db.query<{
      id: string; objectKey: string | null; filename: string | null; sizeBytes: number | null;
      mime: string | null;
    }>(
      `SELECT i.id, i.kind, i.title, i.summary, i.note_text AS "noteText", i.original_url AS "originalUrl",
         i.extracted_title AS "extractedTitle", i.extracted_description AS "extractedDescription",
         i.extracted_text AS "extractedText", i.created_at AS "createdAt", i.updated_at AS "updatedAt",
         j.status AS "extractionStatus", r.object_key AS "objectKey", r.filename, r.mime, r.size_bytes AS "sizeBytes",
         ARRAY(SELECT t.tag_id FROM lifeinbox.item_tags t
               WHERE t.owner_id = i.owner_id AND t.item_id = i.id ORDER BY t.tag_id) AS "tagIds"
       FROM lifeinbox.items i
       LEFT JOIN lifeinbox.files f ON f.owner_id = i.owner_id AND f.item_id = i.id
       LEFT JOIN lifeinbox.upload_reservations r ON r.owner_id = f.owner_id AND r.id = f.item_id AND r.state = 'complete'
       LEFT JOIN lifeinbox.processing_jobs j ON j.owner_id = i.owner_id AND j.item_id = i.id
         AND j.source_revision = i.source_revision AND j.kind = CASE WHEN i.kind = 'url' THEN 'url_extract' ELSE 'file_extract' END
       WHERE i.owner_id = $1 AND ($2::uuid IS NULL OR i.id > $2) ORDER BY i.id LIMIT 50`, [job.ownerId, after],
    )).rows, ({ objectKey, filename, sizeBytes, mime, ...item }) => {
      if (!objectKey || !filename || !sizeBytes) return { ...item, originalFile: null };
      const path = `originals/${item.id}/${safeDownloadName(filename)}`;
      originals.push({ objectKey, sizeBytes, path });
      return { ...item, originalFile: { path, filename, sizeBytes, mime } };
    }, signal);
    await pipeline(Readable.from(items), createWriteStream(join(directory, "items.json"), { mode: 0o600 }), { signal });

    const tags = jsonArray(async (after) => (await db.query<{ id: string; name: string }>(
      `SELECT id, name FROM lifeinbox.tags WHERE owner_id = $1 AND ($2::uuid IS NULL OR id > $2)
       ORDER BY id LIMIT 200`, [job.ownerId, after],
    )).rows, (tag) => tag, signal);
    await pipeline(Readable.from(tags), createWriteStream(join(directory, "tags.json"), { mode: 0o600 }), { signal });
    return { ...header, originals };
  });
}

export async function buildExportArchive(pool: Pool, job: ExportJob, storage: ExportStorage, signal: AbortSignal) {
  const directory = await mkdtemp(join(tmpdir(), "lifeinbox-export-"));
  try {
    const snapshot = await writeSnapshot(pool, job, directory, signal);
    if (!snapshot || !await hasExportLease(pool, job)) return null;
    const zip = new ZipFile();
    const output = zip.outputStream;
    if (!(output instanceof Readable)) throw new Error("ZIP output stream unavailable");
    zip.on("error", (error) => output.destroy(error));
    const stopArchive = new AbortController();
    const archiveSignal = AbortSignal.any([signal, stopArchive.signal]);
    for (const name of ["items.json", "tags.json"]) {
      zip.addReadStreamLazy(`metadata/${name}`, (callback) => {
        const input = createReadStream(join(directory, name), { signal: archiveSignal });
        input.once("error", (error) => output.destroy(error));
        callback(null, input);
      });
    }
    zip.addBuffer(Buffer.from(JSON.stringify({
      formatVersion: 1, snapshotAt: snapshot.snapshotAt.toISOString(), settings: snapshot.settings,
    }, null, 2) + "\n"), "metadata/account.json");
    zip.addBuffer(Buffer.from(
      "LifeInbox account export\n\nmetadata/items.json contains your saved items, note text, and extracted metadata.\n" +
      "Match each item's tagIds to metadata/tags.json. The originalFile path points to the file inside this ZIP.\n" +
      "metadata/account.json contains your settings and the time of the export snapshot.\n",
    ), "README.txt");
    for (const file of snapshot.originals) {
      zip.addReadStreamLazy(file.path, { compress: false, size: file.sizeBytes }, (callback) => {
        const readSignal = AbortSignal.any([archiveSignal, AbortSignal.timeout(30_000)]);
        void storage.read(file.objectKey, file.sizeBytes, readSignal).then(
          (bytes) => callback(null, Readable.from([bytes])),
          (error: Error) => callback(error, Readable.from([])),
        );
      });
    }
    try {
      zip.end();
      await storage.putArchive(job.objectKey, addAbortSignal(archiveSignal, output), archiveSignal);
      return snapshot.snapshotAt;
    } finally {
      stopArchive.abort();
      output.destroy();
    }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
