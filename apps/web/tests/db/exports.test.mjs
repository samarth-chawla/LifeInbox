import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { claimExport, enqueueExport, finishExport, hasExportLease, lockActiveOwner, readExport } from "../../server/db/exports.ts";
import { withTransaction } from "../../server/db/transaction.ts";
import { downloadDisposition, safeDownloadName } from "../../server/uploads/download-name.ts";

test("download names and attachment headers are safe on Windows and Unix", () => {
  assert.equal(safeDownloadName("..\\evil/target.txt"), "_evil_target.txt");
  assert.equal(safeDownloadName("CON.txt"), "_CON.txt");
  const unicode = safeDownloadName("é".repeat(200) + ".txt");
  assert.ok(Buffer.byteLength(unicode) <= 200 && unicode.endsWith(".txt"));
  const header = downloadDisposition('résumé"\r\n.txt');
  assert.ok(!/[\r\n]/.test(header));
  assert.match(header, /filename\*=UTF-8''r%C3%A9sum%C3%A9___\.txt/);
});

test("export attempts use fresh keys and stale leases cannot publish", async (t) => {
  const connectionString = process.env.LIFEINBOX_TEST_DATABASE_URL;
  assert.ok(connectionString, "Set LIFEINBOX_TEST_DATABASE_URL to a dedicated migrated database");
  const db = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  const ids = [];
  t.after(async () => {
    try {
      await db.query("DELETE FROM lifeinbox.export_objects WHERE owner_id = ANY($1::uuid[])", [ids]);
      await db.query("DELETE FROM lifeinbox.account_exports WHERE owner_id = ANY($1::uuid[])", [ids]);
      await db.query("DELETE FROM lifeinbox.owners WHERE id = ANY($1::uuid[])", [ids]);
    } finally { await db.end(); }
  });
  assert.match((await db.query("SELECT current_database() AS name")).rows[0].name, /_test$/);
  const { rows: [owner, other] } = await db.query("INSERT INTO lifeinbox.owners (active) VALUES (true), (true) RETURNING id");
  ids.push(owner.id, other.id);
  const request = () => withTransaction(db, async (client) => {
    assert.equal(await lockActiveOwner(client, owner.id), true);
    return enqueueExport(client, owner.id);
  });
  const first = await request();
  assert.equal(await readExport(db, other.id, first.id), null);
  const abandoned = await claimExport(db);
  assert.equal(abandoned.id, first.id);
  await db.query("UPDATE lifeinbox.account_exports SET lease_expires_at=now() WHERE owner_id=$1 AND id=$2", [owner.id, first.id]);
  const secondAttempt = await claimExport(db);
  assert.notEqual(secondAttempt.objectKey, abandoned.objectKey);
  assert.equal(await hasExportLease(db, abandoned), false);
  assert.equal(await finishExport(db, abandoned, { snapshotAt: new Date() }), false);
  assert.equal(await finishExport(db, secondAttempt, { errorCode: "EXPORT_BUILD_FAILED" }), true);
  await db.query("UPDATE lifeinbox.account_exports SET available_at=now() WHERE owner_id=$1 AND id=$2", [owner.id, first.id]);
  const finalAttempt = await claimExport(db);
  assert.equal(finalAttempt.attempt, 3);
  assert.equal(await finishExport(db, finalAttempt, { errorCode: "EXPORT_BUILD_FAILED" }), true);
  assert.equal((await readExport(db, owner.id, first.id)).status, "failed");
  for (let n = 0; n < 2; n += 1) {
    const next = await request();
    assert.ok(next);
    await db.query("UPDATE lifeinbox.account_exports SET status='failed' WHERE owner_id=$1 AND id=$2", [owner.id, next.id]);
  }
  assert.equal(await request(), null);
});
