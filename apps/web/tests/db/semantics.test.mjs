import assert from "node:assert/strict";
import test from "node:test";
import { URLSearchParams } from "node:url";
import { Pool } from "pg";
import { parseSearchParams } from "../../lib/search.ts";
import { claimEmbeddingJob, enqueueEmbeddingBatch, finishEmbeddingJob, readSemanticStatus, setSemanticEnabled } from "../../server/db/embeddings.ts";
import { createItem } from "../../server/db/items.ts";
import { findSemanticItems } from "../../server/db/semantic-search.ts";
import { replaceItemTags } from "../../server/db/tags.ts";
import { embeddingModelKey, serializeEmbedding, splitEmbeddingSource } from "../../server/embeddings/model.ts";

const vector = (position) => Array.from({ length: 384 }, (_, i) => Number(i === position));

test("embedding input is deterministic and limited, and vectors must have compatible dimensions", () => {
  const long = "Example phrase. ".repeat(8000);
  const chunks = splitEmbeddingSource(long);
  assert.deepEqual(chunks, splitEmbeddingSource(long));
  assert.equal(chunks.length, 48);
  assert.ok(chunks.every((chunk) => chunk.length <= 1000 && chunk.length > 0));
  assert.throws(() => serializeEmbedding([1]));
  assert.throws(() => serializeEmbedding(Array(384).fill(0)));
  assert.throws(() => serializeEmbedding(Array(384).fill(Infinity)));
});

test("semantic jobs and results respect opt-in, model, filters, edits and deletion", async (t) => {
  const connectionString = process.env.LIFEINBOX_TEST_DATABASE_URL;
  assert.ok(connectionString, "Set LIFEINBOX_TEST_DATABASE_URL to a dedicated migrated database");
  const db = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  let owners = [];
  t.after(async () => {
    try {
      if (owners.length) {
        await db.query("DELETE FROM lifeinbox.items WHERE owner_id = ANY($1::uuid[])", [owners]);
        await db.query("DELETE FROM lifeinbox.tags WHERE owner_id = ANY($1::uuid[])", [owners]);
        await db.query("DELETE FROM lifeinbox.owners WHERE id = ANY($1::uuid[])", [owners]);
      }
    } finally { await db.end(); }
  });
  const { rows: [database] } = await db.query("SELECT current_database() AS name");
  assert.match(database.name, /_test$/);
  const { rows: [first, second] } = await db.query("INSERT INTO lifeinbox.owners (active) VALUES (true), (true) RETURNING id");
  owners = [first.id, second.id];
  const shoes = await createItem(db, first.id, { kind: "note", title: "Storage", noteText: "Running shoes are in the hall closet." });
  const budget = await createItem(db, first.id, { kind: "note", title: "Budget", noteText: "Plan the renovation costs." });
  const privateNote = await createItem(db, second.id, { kind: "note", title: "Private sneakers", noteText: "There is a shoe box." });
  await replaceItemTags(db, first.id, shoes.id, ["Home"]);
  const match = (extra = "", ownerId = first.id) => findSemanticItems(db, ownerId, vector(0),
    parseSearchParams(new URLSearchParams(`q=Where+are+my+sneakers${extra}`)));

  await enqueueEmbeddingBatch(db);
  assert.equal(await claimEmbeddingJob(db), null);
  assert.equal(await setSemanticEnabled(db, first.id, true), true);
  assert.equal(await setSemanticEnabled(db, second.id, true), true);
  assert.equal((await readSemanticStatus(db, first.id)).pending, 2);
  await enqueueEmbeddingBatch(db);
  for (let n = 0; n < 3; n++) {
    const job = await claimEmbeddingJob(db);
    assert.ok(job);
    assert.equal(await finishEmbeddingJob(db, job, [{ text: job.sourceText, values: vector(job.itemId === budget.id ? 1 : 0) }]), true);
    assert.equal(await finishEmbeddingJob(db, job, [{ text: "Duplicate", values: vector(0) }]), false);
  }
  assert.deepEqual((await match()).items.map((item) => item.id), [shoes.id, budget.id]);
  assert.deepEqual((await match("&tag=Home&kind=note")).items.map((item) => item.id), [shoes.id]);
  assert.deepEqual((await match("&kind=pdf")).items, []);
  assert.deepEqual((await match("", second.id)).items.map((item) => item.id), [privateNote.id]);

  await db.query("UPDATE lifeinbox.items SET title = 'New location' WHERE owner_id = $1 AND id = $2", [first.id, shoes.id]);
  await db.query("INSERT INTO lifeinbox.embedding_jobs (owner_id, item_id, model_key, source_revision, status) VALUES ($1, $2, 'obsolete', 1, 'succeeded')", [first.id, shoes.id]);
  await db.query("INSERT INTO lifeinbox.embedding_chunks VALUES ($1, $2, 'obsolete', 0, 'Obsolete chunk', $3::vector)", [first.id, shoes.id, serializeEmbedding(vector(0))]);
  assert.deepEqual((await match()).items.map((item) => item.id), [budget.id]);
  await enqueueEmbeddingBatch(db);
  const revoked = await claimEmbeddingJob(db);
  assert.equal(revoked.itemId, shoes.id);
  assert.equal(await setSemanticEnabled(db, first.id, false), true);
  assert.equal(await finishEmbeddingJob(db, revoked, [{ text: "Stale chunk", values: vector(0) }]), false);
  assert.deepEqual((await match()).items, []);
  assert.equal((await db.query("SELECT 1 FROM lifeinbox.embedding_chunks WHERE owner_id = $1", [first.id])).rowCount, 0);

  await db.query("DELETE FROM lifeinbox.items WHERE owner_id = $1 AND id = $2", [second.id, privateNote.id]);
  assert.deepEqual((await match("", second.id)).items, []);
  assert.equal((await db.query("SELECT 1 FROM lifeinbox.embedding_jobs WHERE owner_id = $1 AND model_key = $2", [second.id, embeddingModelKey])).rowCount, 0);
});
