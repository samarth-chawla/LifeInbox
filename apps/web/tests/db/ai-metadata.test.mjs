import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { acceptAiMetadataDraft, claimAiMetadata, enqueueAiMetadata, finishAiMetadata, readAiMetadataConsent, readMetadataReview, startAiMetadataDispatch,
  writeAiMetadataConsent } from "../../server/db/ai-metadata.ts";
import { createItem } from "../../server/db/items.ts";
import { resolveTrial } from "../../server/db/trials.ts";
import { metadataModels } from "../../server/metadata/config.ts";
import { requestMetadata } from "../../server/metadata/provider.ts";

const draft = { title: "Weekly receipt", summary: "A short account of the receipts.", tags: ["Finance"] };
const groq = { provider: "groq", model: metadataModels.groq, apiKey: "test-only-groq-key" };
const openai = { provider: "openai", model: metadataModels.openai, apiKey: "test-only-openai-key" };

test("AI SDK adapters send structured requests directly to the configured provider", async () => {
  const input = { title: "Owner title", excerpt: "Fixture text" };
  const captured = [];
  const send = async (url, options) => {
    captured.push({ url, options, body: JSON.parse(options.body) });
    return url.includes("groq.com") ? globalThis.Response.json({
      choices: [{ index: 0, finish_reason: "stop", message: { content: JSON.stringify(draft) } }],
    }) : globalThis.Response.json({
      status: "completed", output: [{ type: "message", role: "assistant", id: "msg_test",
        content: [{ type: "output_text", text: JSON.stringify(draft), annotations: [] }] }],
      usage: { input_tokens: 10, output_tokens: 10 },
    });
  };
  assert.deepEqual(await requestMetadata(groq, input, AbortSignal.timeout(1000), send), { data: draft });
  assert.deepEqual(await requestMetadata(openai, input, AbortSignal.timeout(1000), send), { data: draft });
  const [groqCall, openaiCall] = captured;
  assert.equal(groqCall.url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(groqCall.body.response_format.json_schema.strict, true);
  const schema = groqCall.body.response_format.json_schema.schema;
  assert.equal(schema.properties.summary.maxLength, 600);
  assert.equal(schema.properties.tags.maxItems, 5);
  assert.deepEqual(JSON.parse(groqCall.body.messages.find(({ role }) => role === "user").content), input);
  assert.equal(openaiCall.url, "https://api.openai.com/v1/responses");
  assert.equal(openaiCall.body.store, false);
  assert.equal(openaiCall.body.text.format.strict, true);
  for (const { body, options } of captured) {
    assert.equal(options.redirect, "error");
    assert.equal(body.tools?.length ?? 0, 0);
  }
});

test("the Groq adapter rejects invalid or truncated drafts and returns rate limits to the worker", async () => {
  const input = { title: "Title", excerpt: "Text" };
  const send = (finish, content) => async () => globalThis.Response.json({
    choices: [{ index: 0, finish_reason: finish, message: { content: JSON.stringify(content) } }],
  });
  const invalid = { code: "AI_INVALID_OUTPUT", retryable: false };
  assert.deepEqual(await requestMetadata(groq, input, AbortSignal.timeout(1000), send("length", draft)),
    { code: "AI_OUTPUT_TRUNCATED", retryable: false });
  assert.deepEqual(await requestMetadata(groq, input, AbortSignal.timeout(1000), send("stop", { ...draft, tags: ["bad, tag"] })), invalid);
  assert.deepEqual(await requestMetadata(groq, input, AbortSignal.timeout(1000), send("stop", { ...draft, summary: "x".repeat(601) })), invalid);
  assert.deepEqual(await requestMetadata(groq, input, AbortSignal.timeout(1000), send("stop", { ...draft, summary: "A short account\nof the receipts." })),
    { data: draft });
  let attempts = 0;
  const limited = await requestMetadata(groq, input, AbortSignal.timeout(1000), async () => {
    attempts += 1;
    return globalThis.Response.json({ error: { message: "rate limited", type: "rate_limit" } }, { status: 429 });
  });
  assert.deepEqual(limited, { code: "AI_TEMPORARY_FAILURE", retryable: true });
  assert.equal(attempts, 1);
});

test("metadata jobs are private, bounded and recheck consent at dispatch and completion", async (t) => {
  const connectionString = process.env.LIFEINBOX_TEST_DATABASE_URL;
  assert.ok(connectionString, "Set LIFEINBOX_TEST_DATABASE_URL to a dedicated migrated database");
  const db = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  const ids = [];
  t.after(async () => {
    try {
      await db.query("DELETE FROM lifeinbox.items WHERE owner_id = ANY($1::uuid[])", [ids]);
      await db.query("DELETE FROM lifeinbox.owners WHERE id = ANY($1::uuid[])", [ids]);
    } finally { await db.end(); }
  });
  const database = (await db.query("SELECT current_database() AS name")).rows[0];
  assert.match(database.name, /_test$/);
  const { rows: [first, second] } = await db.query("INSERT INTO lifeinbox.owners (active) VALUES (true), (true) RETURNING id");
  ids.push(first.id, second.id);
  await resolveTrial(db, first.id, () => 100);
  const item = await createItem(db, first.id, { kind: "note", title: "My title", noteText: "Receipt details" });
  assert.equal(await writeAiMetadataConsent(db, first.id, "groq"), true);
  assert.equal(await readAiMetadataConsent(db, first.id), "groq");
  assert.equal(await enqueueAiMetadata(db, first.id, item.id, groq), null);
  assert.equal(await enqueueAiMetadata(db, first.id, item.id, groq), null);
  assert.equal((await db.query("SELECT requests FROM lifeinbox.ai_metadata_daily_usage WHERE owner_id=$1", [first.id])).rows[0].requests, 1);
  assert.equal(await readMetadataReview(db, second.id, item.id, groq), null);
  assert.equal(await claimAiMetadata(db, openai), null);
  const withdrawn = await claimAiMetadata(db, groq);
  assert.equal(withdrawn.itemId, item.id);
  await writeAiMetadataConsent(db, first.id, null);
  assert.equal(await startAiMetadataDispatch(db, withdrawn, () => assert.fail("dispatch without consent")), null);
  assert.equal(await finishAiMetadata(db, withdrawn, { data: draft }), false);

  await writeAiMetadataConsent(db, first.id, "groq");
  await enqueueAiMetadata(db, first.id, item.id, groq);
  const running = await claimAiMetadata(db, groq);
  const providerResponse = Promise.withResolvers();
  const dispatch = await startAiMetadataDispatch(db, running, async (input, markDispatched) => {
    assert.deepEqual(input, { title: "My title", excerpt: "Receipt details" });
    markDispatched();
    return providerResponse.promise;
  });
  assert.ok(dispatch);
  await writeAiMetadataConsent(db, first.id, "openai");
  assert.equal(await readAiMetadataConsent(db, first.id), "openai");
  providerResponse.resolve({ data: draft });
  assert.equal(await finishAiMetadata(db, running, await dispatch.pending), false);
  assert.equal((await readMetadataReview(db, first.id, item.id, groq)).job, null);

  await writeAiMetadataConsent(db, first.id, "groq");
  await enqueueAiMetadata(db, first.id, item.id, groq);
  const retry = await claimAiMetadata(db, groq);
  assert.equal(await finishAiMetadata(db, retry, { code: "AI_TEMPORARY_FAILURE", retryable: true }), true);
  assert.equal((await readMetadataReview(db, first.id, item.id, groq)).job.status, "queued");
  await db.query("UPDATE lifeinbox.ai_metadata_jobs SET attempt=2, available_at=clock_timestamp() WHERE owner_id=$1 AND item_id=$2", [first.id, item.id]);
  const last = await claimAiMetadata(db, groq);
  assert.equal(last.attempt, 3);
  assert.equal(await finishAiMetadata(db, last, { code: "AI_TEMPORARY_FAILURE", retryable: true }), true);
  assert.equal((await readMetadataReview(db, first.id, item.id, groq)).job.status, "failed");
  assert.equal(await enqueueAiMetadata(db, first.id, item.id, groq), null);
  const current = await claimAiMetadata(db, groq);
  assert.equal(await finishAiMetadata(db, current, { data: draft }), true);
  await db.query("UPDATE lifeinbox.items SET title=$3 WHERE owner_id=$1 AND id=$2", [first.id, item.id, "Manual title"]);
  assert.equal((await readMetadataReview(db, first.id, item.id, groq)).job, null);
  assert.equal(await acceptAiMetadataDraft(db, first.id, item.id, current.requestId), false);
  await db.query("UPDATE lifeinbox.ai_metadata_daily_usage SET requests=10 WHERE owner_id=$1", [first.id]);
  assert.equal(await enqueueAiMetadata(db, first.id, item.id, groq), "AI_DAILY_LIMIT");
});
