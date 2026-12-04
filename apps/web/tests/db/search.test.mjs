import assert from "node:assert/strict";
import test from "node:test";
import { URLSearchParams } from "node:url";
import { Pool } from "pg";
import { parseSearchParams } from "../../lib/search.ts";
import { createItem } from "../../server/db/items.ts";
import { searchSavedItems } from "../../server/db/search.ts";
import { replaceItemTags } from "../../server/db/tags.ts";
import { insertReservation } from "../../server/db/uploads.ts";

test("keyword search ranks and filters owned documents using current extraction results", async (t) => {
  const connectionString = process.env.LIFEINBOX_TEST_DATABASE_URL;
  assert.ok(connectionString, "Set LIFEINBOX_TEST_DATABASE_URL to a dedicated migrated database");
  const db = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  let fixtureOwners = [];
  t.after(async () => {
    try {
      if (fixtureOwners.length) {
        await db.query("DELETE FROM lifeinbox.items WHERE owner_id = ANY($1::uuid[])", [fixtureOwners]);
        await db.query("DELETE FROM lifeinbox.upload_reservations WHERE owner_id = ANY($1::uuid[])", [fixtureOwners]);
        await db.query("DELETE FROM lifeinbox.tags WHERE owner_id = ANY($1::uuid[])", [fixtureOwners]);
        await db.query("DELETE FROM lifeinbox.owners WHERE id = ANY($1::uuid[])", [fixtureOwners]);
      }
    } finally {
      await db.end();
    }
  });
  const { rows: [database] } = await db.query("SELECT current_database() AS name");
  assert.match(database.name, /_test$/);
  const { rows: [owner, other] } = await db.query("INSERT INTO lifeinbox.owners (active) VALUES (true), (true) RETURNING id");
  fixtureOwners = [owner.id, other.id];
  const find = (query, who = owner.id) => {
    const params = parseSearchParams(new URLSearchParams(query));
    assert.ok(params);
    return searchSavedItems(db, who, params);
  };

  const note = await createItem(db, owner.id, { kind: "note", title: "Aurora checklist", noteText: "Put a receipt into the ledger." });
  await replaceItemTags(db, owner.id, note.id, ["Finance"]);
  await db.query("UPDATE lifeinbox.items SET created_at = '2026-10-15 23:59:59+00' WHERE owner_id = $1 AND id = $2", [owner.id, note.id]);
  const lowerRank = await createItem(db, owner.id, { kind: "note", title: "Other checklist", noteText: "Aurora" });
  const foreign = await createItem(db, other.id, { kind: "note", title: "Aurora foreign", noteText: "Private receipt." });
  await replaceItemTags(db, other.id, foreign.id, ["Finance"]);

  const originals = "https://example.org/lighthouse-report";
  const link = await createItem(db, owner.id, { kind: "url", title: "Saved article", originalUrl: originals });
  const file = await createItem(db, owner.id, { kind: "pdf", title: "Scanned form" });
  await insertReservation(db, owner.id, file.id, { kind: "pdf", mime: "application/pdf", title: file.title, filename: "Tax_Invoice_2026.pdf", sizeBytes: 42 });
  await db.query("UPDATE lifeinbox.upload_reservations SET state = 'complete' WHERE owner_id = $1 AND id = $2", [owner.id, file.id]);
  await db.query("INSERT INTO lifeinbox.files (owner_id, item_id) VALUES ($1, $2)", [owner.id, file.id]);
  await db.query(
    `INSERT INTO lifeinbox.processing_jobs (owner_id, item_id, kind, source_revision, status, available_at)
     VALUES ($1, $2, 'url_extract', 1, 'succeeded', now()), ($1, $3, 'file_extract', 1, 'queued', now() + interval '7 days')`,
    [owner.id, link.id, file.id],
  );
  await db.query("UPDATE lifeinbox.items SET extracted_text = 'Beacon ships at night.' WHERE owner_id = $1 AND id = $2", [owner.id, link.id]);
  await db.query("UPDATE lifeinbox.items SET extracted_text = 'Obsolete watermark' WHERE owner_id = $1 AND id = $2", [owner.id, file.id]);

  assert.deepEqual((await find("q=aurora")).items.map((item) => item.id), [note.id, lowerRank.id]);
  const [tagged] = (await find("q=FINANCE%20receipt&kind=note")).items;
  assert.equal(tagged.id, note.id);
  assert.match(tagged.snippet, /receipt/);
  assert.match(tagged.snippet, /Finance/);
  assert.deepEqual(tagged.tags, ["Finance"]);
  assert.deepEqual((await find("tag=Finance&from=2026-10-15&to=2026-10-15")).items.map((item) => item.id), [note.id]);
  assert.deepEqual((await find("tag=finance")).items, []);
  assert.deepEqual((await find("q=receipt", other.id)).items.map((item) => item.id), [foreign.id]);
  assert.equal((await find("q=lighthouse%20beacon")).items[0].originalUrl, originals);
  assert.equal((await find("q=invoice%202026&kind=pdf")).items[0].filename, "Tax_Invoice_2026.pdf");
  assert.deepEqual((await find("q=watermark")).items, []);
  await db.query("UPDATE lifeinbox.processing_jobs SET status = 'failed' WHERE owner_id = $1 AND item_id = $2", [owner.id, file.id]);
  assert.equal((await find("q=invoice")).items[0].id, file.id);
  await db.query("UPDATE lifeinbox.processing_jobs SET status = 'succeeded' WHERE owner_id = $1 AND item_id = $2", [owner.id, file.id]);
  assert.equal((await find("q=watermark")).items[0].id, file.id);
  await db.query("DELETE FROM lifeinbox.items WHERE owner_id = $1 AND id = $2", [owner.id, file.id]);
  assert.deepEqual((await find("q=invoice")).items, []);

  await db.query(`INSERT INTO lifeinbox.items (owner_id, kind, title, note_text)
                  SELECT $1, 'note', 'Paginated ' || n, 'Fixture' FROM generate_series(1, 23) AS n`, [owner.id]);
  const first = await find("q=paginated");
  const second = await find("q=paginated&page=2");
  assert.equal(first.items.length, 20);
  assert.equal(first.hasMore, true);
  assert.equal(second.items.length, 3);
  assert.equal(second.hasMore, false);
  assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 23);
  await db.query("UPDATE lifeinbox.owners SET active = false WHERE id = $1", [owner.id]);
  assert.deepEqual((await find("q=aurora")).items, []);
});
