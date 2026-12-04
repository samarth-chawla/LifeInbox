import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { createItem } from "../../server/db/items.ts";
import { claimFileJob, finishExtractionJob } from "../../server/db/processing-jobs.ts";
import { insertReservation, readSavedFile } from "../../server/db/uploads.ts";

test("file extraction requires the current lease and discards results after deletion", async (t) => {
  const connectionString = process.env.LIFEINBOX_TEST_DATABASE_URL;
  assert.ok(connectionString, "Set LIFEINBOX_TEST_DATABASE_URL to a dedicated migrated database");
  const db = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  let fixtureOwner;
  t.after(async () => {
    try {
      if (fixtureOwner) {
        await db.query("DELETE FROM lifeinbox.items WHERE owner_id = $1", [fixtureOwner]);
        await db.query("DELETE FROM lifeinbox.upload_reservations WHERE owner_id = $1", [fixtureOwner]);
        await db.query("DELETE FROM lifeinbox.owners WHERE id = $1", [fixtureOwner]);
      }
    } finally {
      await db.end();
    }
  });
  const { rows: [database] } = await db.query("SELECT current_database() AS name");
  assert.match(database.name, /_test$/);
  const { rows: [owner] } = await db.query("INSERT INTO lifeinbox.owners DEFAULT VALUES RETURNING id");
  fixtureOwner = owner.id;
  const item = await createItem(db, owner.id, { kind: "document", title: "Private text fixture" });
  const key = [owner.id, item.id];
  await insertReservation(db, owner.id, item.id, {
    kind: "document", filename: "fixture.txt", title: item.title, mime: "text/plain", sizeBytes: 4,
  });
  await db.query("UPDATE lifeinbox.upload_reservations SET state = 'complete' WHERE owner_id = $1 AND id = $2", key);
  await db.query("INSERT INTO lifeinbox.files (owner_id, item_id) VALUES ($1, $2)", key);
  await db.query(`INSERT INTO lifeinbox.processing_jobs (owner_id, item_id, kind, source_revision)
    VALUES ($1, $2, 'file_extract', $3)`, [...key, item.sourceRevision]);

  const first = await claimFileJob(db);
  assert.equal(first.itemId, item.id);
  assert.equal(first.objectKey, `originals/${owner.id}/${item.id}`);
  assert.equal(await claimFileJob(db), null);
  await db.query("UPDATE lifeinbox.processing_jobs SET lease_expires_at = now() WHERE owner_id = $1 AND item_id = $2", key);
  const current = await claimFileJob(db);
  assert.equal(current.attempt, 2);
  const result = { title: null, description: null, text: "test" };
  assert.equal(await finishExtractionJob(db, first, result), false);
  assert.equal((await readSavedFile(db, owner.id, item.id)).textPreview, null);

  await db.query("DELETE FROM lifeinbox.items WHERE owner_id = $1 AND id = $2", key);
  assert.equal(await finishExtractionJob(db, current, result), false);
  assert.equal(await readSavedFile(db, owner.id, item.id), null);
});
