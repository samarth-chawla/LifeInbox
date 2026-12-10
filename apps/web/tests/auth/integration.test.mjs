import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import { Pool } from "pg";
import { SMTPServer } from "smtp-server";

const host = "127.0.0.1";
const databaseUrl = process.env.LIFEINBOX_TEST_DATABASE_URL;
const testBrowser = process.env.LIFEINBOX_TEST_BROWSER === "1";

async function waitFor(check, message, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error(message);
}

async function availablePort() {
  const socket = createServer().listen(0, host);
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

function mailBody(mail) {
  const [, ...body] = mail.split(/\r?\n\r?\n/);
  return Buffer.from(body.join("").replace(/\s/g, ""), "base64")
    .toString("utf8");
}

function sessionCookie(response) {
  const cookie = response.headers.getSetCookie().find((value) => value.includes("session_token="));
  assert.ok(cookie, "Expected a session cookie");
  assert.ok(/;\s*HttpOnly\b/i.test(cookie), "Session cookie must be HttpOnly");
  assert.ok(/;\s*SameSite=Lax\b/i.test(cookie), "Session cookie must use SameSite=Lax");
  return cookie.split(";", 1)[0];
}

test("Authentication and owner-scoped routes against PostgreSQL", { timeout: testBrowser ? 180_000 : 120_000 }, async (t) => {
  assert.ok(databaseUrl, "Set LIFEINBOX_TEST_DATABASE_URL to a dedicated migrated database");
  const db = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
  t.after(() => db.end());
  const database = (await db.query("SELECT current_database() AS name")).rows[0].name;
  assert.ok(database.endsWith("_test"), "Use a disposable database whose name ends in _test");
  await db.query('SELECT 1 FROM auth."user" LIMIT 1');

  const mailbox = [];
  const smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["AUTH", "STARTTLS"],
    onData(stream, session, done) {
      const chunks = [];
      stream.on("data", (chunk) => chunks.push(chunk));
      stream.once("error", done);
      stream.once("end", () => {
        mailbox.push({
          recipients: session.envelope.rcptTo.map((recipient) => recipient.address),
          raw: Buffer.concat(chunks).toString("utf8"),
        });
        done();
      });
    },
  });
  await new Promise((resolve, reject) => {
    smtp.once("error", reject);
    smtp.listen(0, host, resolve);
  });
  t.after(() => new Promise((resolve) => smtp.close(resolve)));

  const objects = new Map();
  const multipartUploads = new Map();
  let failDelete = false;
  let failRead = false;
  let beforeRead;
  const storage = createHttpServer(async (request, response) => {
    const url = new URL(request.url, "http://storage.test");
    const key = url.pathname;
    const original = key.startsWith("/private-test/originals/");
    const archive = key.startsWith("/private-test/exports/");
    const signed = request.method === "GET" && url.searchParams.has("X-Amz-Signature");
    if (key === "/private-test/" && request.method === "GET" && url.searchParams.has("uploads")) {
      if (!request.headers.authorization) return response.writeHead(403).end();
      const prefix = "/private-test/" + url.searchParams.get("prefix");
      const uploads = [...multipartUploads].filter(([path]) => path.startsWith(prefix))
        .map(([path, id]) => `<Upload><Key>${path.slice("/private-test/".length)}</Key><UploadId>${id}</UploadId></Upload>`);
      return response.writeHead(200, { "Content-Type": "application/xml" })
        .end(`<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>${uploads.join("")}</ListMultipartUploadsResult>`);
    }
    if ((!request.headers.authorization && !signed) || (!original && !archive)) {
      response.writeHead(403).end();
      return;
    }
    if (request.method === "PUT") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (original && (request.headers["if-none-match"] !== "*" ||
          request.headers["content-md5"] !== createHash("md5").update(bytes).digest("base64"))) {
        response.writeHead(400).end();
      } else if (objects.has(key)) {
        response.writeHead(412).end();
      } else {
        objects.set(key, bytes);
        response.writeHead(200, { ETag: '"test"' }).end();
      }
    } else if (request.method === "DELETE") {
      if (failDelete) response.writeHead(503).end();
      else {
        const uploadId = url.searchParams.get("uploadId");
        if (uploadId !== null) {
          if (multipartUploads.get(key) === uploadId) multipartUploads.delete(key);
        } else objects.delete(key);
        response.writeHead(204).end();
      }
    } else if (request.method === "GET") {
      const bytes = objects.get(key);
      if (original) await beforeRead?.();
      if (failRead) response.writeHead(503).end();
      else if (bytes) {
        const disposition = url.searchParams.get("response-content-disposition");
        response.writeHead(200, {
          "Content-Length": bytes.length,
          ...(signed && disposition ? { "Content-Disposition": disposition } : {}),
        }).end(bytes);
      }
      else response.writeHead(404).end();
    } else if (request.method === "HEAD") {
      const bytes = objects.get(key);
      if (bytes) response.writeHead(200, { "Content-Length": bytes.length }).end();
      else response.writeHead(404).end();
    } else response.writeHead(405).end();
  }).listen(0, host);
  await once(storage, "listening");
  t.after(() => new Promise((resolve) => storage.close(resolve)));
  const storageEnv = {
    S3_ENDPOINT: `http://${host}:${storage.address().port}`,
    S3_REGION: "auto",
    S3_BUCKET: "private-test",
    S3_ACCESS_KEY_ID: "test-key",
    S3_SECRET_ACCESS_KEY: "test-secret",
    UPLOAD_MAX_BYTES: "100",
  };

  const port = await availablePort();
  const base = `http://${host}:${port}`;
  const serverFile = fileURLToPath(new URL("serve.mjs", import.meta.url));
  const authEnv = {
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_URL: base,
    BETTER_AUTH_SECRET: randomBytes(48).toString("hex"),
    AUTH_SMTP_URL: `smtp://${host}:${smtp.server.address().port}`,
    AUTH_EMAIL_FROM: "lifeinbox@example.test",
  };
  async function runWorker(name) {
    const worker = fileURLToPath(new URL(`../../scripts/${name}.mjs`, import.meta.url));
    const child = spawn(process.execPath, ["--conditions=react-server", worker, "--once"], {
      env: { ...process.env, ...storageEnv, ...authEnv, NODE_ENV: "development" },
      stdio: "ignore",
      windowsHide: true,
    });
    return (await once(child, "exit"))[0];
  }
  const app = spawn(process.execPath, [serverFile, String(port)], {
    env: {
      ...process.env,
      ...storageEnv,
      NODE_ENV: "development",
      NEXT_TELEMETRY_DISABLED: "1",
      EMBEDDING_MODEL_CACHE: fileURLToPath(new URL(`./missing-model-${randomUUID()}/`, import.meta.url)),
      LLM_PROVIDER: "groq",
      LLM_API_KEY: "local-test-placeholder",
      ...authEnv,
      TRIAL_STORAGE_ALLOWANCE_BYTES: "100",
      AUTH_TRUSTED_CLIENT_IP_HEADER: "x-lifeinbox-test-ip",
    },
    stdio: "ignore",
    windowsHide: true,
  });
  const exited = once(app, "exit");
  t.after(async () => {
    if (app.exitCode !== null || app.signalCode !== null) return;
    app.kill("SIGTERM");
    await exited;
  });
  await waitFor(async () => {
    if (app.exitCode !== null) throw new Error("Next.js exited before the integration server was ready");
    try { return (await fetch(base, { signal: AbortSignal.timeout(3_000) })).ok; } catch { return false; }
  }, "Integration server did not start");

  const octets = randomBytes(3);
  const testIp = `10.${octets[0]}.${octets[1]}.${octets[2]}`;
  const password = randomBytes(24).toString("hex");
  const first = `first-${randomUUID()}@example.test`;
  const second = `second-${randomUUID()}@example.test`;

  function request(path, { payload, body, cookie, headers = {}, method = payload === undefined ? "GET" : "POST" } = {}) {
    return fetch(new URL(path, base), {
      method,
      redirect: "manual",
      headers: {
        Origin: base,
        "x-lifeinbox-test-ip": testIp,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body ?? (payload === undefined ? undefined : JSON.stringify(payload)),
      signal: AbortSignal.timeout(20_000),
    });
  }

  function auth(path, options) {
    return request(`/api/auth${path}`, options);
  }

  async function emailMessage(email, subject, offset = 0) {
    const mail = await waitFor(
      () => mailbox.slice(offset).find((entry) => entry.recipients.includes(email) && entry.raw.includes(`Subject: ${subject}`)),
      "The test SMTP inbox did not receive the expected email",
    );
    const body = mailBody(mail.raw);
    const link = body.split(/\r?\n/).find((line) => /^https?:\/\//.test(line));
    assert.ok(link, "Expected a URL in the test email");
    assert.equal(new URL(link).origin, base);
    return { link, code: body.match(/verification page: (\d{6})\b/)?.[1] };
  }

  async function register(email) {
    const response = await auth("/sign-up/email", { payload: { name: "LifeInbox Test", email, password, callbackURL: "/sign-in" } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, next: "/verify-email" });
    assert.ok(!response.headers.getSetCookie().some((value) => value.includes("session_token=")));
    const row = await db.query(
      `SELECT u.id AS subject, i.owner_id,
              a.password IS NOT NULL AND a.password <> $2 AS password_hashed
         FROM auth."user" u
         JOIN lifeinbox.owner_identities i ON i.provider = 'better-auth' AND i.subject = u.id
         JOIN auth.account a ON a."userId" = u.id
        WHERE u.email = $1`,
      [email, password],
    );
    assert.equal(row.rowCount, 1);
    assert.equal(row.rows[0].password_hashed, true);
    assert.match(row.rows[0].owner_id, /^[0-9a-f-]{36}$/);
    assert.notEqual(row.rows[0].owner_id, row.rows[0].subject);
    return row.rows[0];
  }

  async function signIn(email, secret = password) {
    const response = await auth("/sign-in/email", { payload: { email, password: secret } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    return sessionCookie(response);
  }

  await t.test("signed-out and invalid sessions are rejected", async () => {
    assert.equal((await request("/api/v1/me")).status, 401);
    assert.equal((await request("/api/v1/me", { cookie: "better-auth.session_token=invalid" })).status, 401);
    const response = await auth("/sign-up/email", {
      payload: { name: "Untrusted Origin", email: `untrusted-${randomUUID()}@example.test`, password },
      headers: { Origin: "https://untrusted.example", "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors" },
    });
    assert.equal(response.status, 403);
  });

  await t.test("auth pages render and protected pages redirect signed-out users", async () => {
    const signInPage = await request("/sign-in");
    assert.equal(signInPage.status, 200);
    assert.match(await signInPage.text(), /<form[^>]*method="post"/i);
    for (const [path, heading] of [
      ["/sign-up", "Create an account"],
      ["/forgot-password", "Reset your password"],
      ["/verify-email", "Verify your email"],
    ]) {
      const page = await request(path);
      assert.equal(page.status, 200, path);
      const html = await page.text();
      assert.ok(html.includes(heading), path);
      if (path === "/verify-email") {
        assert.match(html, /autocomplete="one-time-code"/i);
        assert.match(html, /Send a new verification email/);
      }
    }
    assert.equal((await request("/unknown-auth-screen")).status, 404);
    const reset = await request("/reset-password");
    assert.equal(reset.headers.get("referrer-policy"), "no-referrer");
    assert.equal(reset.headers.get("cache-control"), "no-store");
    for (const path of ["/account", "/dashboard"]) {
      const page = await request(path);
      assert.equal(page.status, 307, path);
      assert.equal(new URL(page.headers.get("location"), base).pathname, "/sign-in");
    }
  });

  const firstOwner = await register(first);
  const secondOwner = await register(second);
  await t.test("verification mail includes both a link and a code", async () => {
    assert.notEqual(firstOwner.owner_id, secondOwner.owner_id);
    assert.equal((await auth("/sign-in/email", { payload: { email: first, password } })).status, 403);
    const linkMail = await emailMessage(second, "Verify your LifeInbox email");
    assert.ok(linkMail.code, "Expected a six-digit code alongside the link");
    const verified = await request(linkMail.link);
    assert.equal(verified.status, 302);
    assert.equal(new URL(verified.headers.get("location"), base).pathname, "/sign-in");
  });

  await t.test("repeat signup goes to sign-in for verified and unverified emails", async () => {
    await emailMessage(first, "Verify your LifeInbox email");
    const identifiers = [first, second].map((email) => `email-verification-otp-${email}`);
    const selectCodes = 'SELECT identifier, value, "expiresAt" FROM auth.verification WHERE identifier = ANY($1) ORDER BY identifier';
    const before = await db.query(selectCodes, [identifiers]);
    for (const email of [first, second]) {
      const response = await auth("/sign-up/email", {
        payload: { name: "Repeat Signup Fixture", email: email.toUpperCase(), password: `${password}different`, callbackURL: "/sign-in" },
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, next: "/sign-in" });
      assert.equal(response.headers.getSetCookie().length, 0);
    }
    assert.deepEqual((await db.query(selectCodes, [identifiers])).rows, before.rows);
  });

  await t.test("a new verification code replaces an expired code and can be used once", async () => {
    const path = "/email-otp/verify-email";
    const original = await emailMessage(first, "Verify your LifeInbox email");
    assert.ok(original.code, "Expected a code in the signup email");
    const identifier = `email-verification-otp-${first}`;
    const storedCode = await db.query(
      'UPDATE auth.verification SET "expiresAt" = now() - interval \'1 minute\' WHERE identifier = $1 RETURNING value',
      [identifier],
    );
    assert.equal(storedCode.rowCount, 1);
    assert.ok(!storedCode.rows[0].value.startsWith(`${original.code}:`), "The code must not be stored in plaintext");
    assert.equal((await auth(path, { payload: { email: first, otp: original.code } })).status, 400);

    const offset = mailbox.length;
    const resend = await auth("/send-verification-email", { payload: { email: first, callbackURL: "/sign-in" } });
    assert.equal(resend.status, 200);
    const { code } = await emailMessage(first, "Verify your LifeInbox email", offset);
    assert.ok(code, "Expected a code in the replacement email");
    const payload = { email: first, otp: code };
    assert.equal((await auth(path, { payload, headers: { Origin: "https://untrusted.example" } })).status, 403);
    const wrongCode = (code[0] === "1" ? "2" : "1") + code.slice(1);
    assert.equal((await auth(path, { payload: { ...payload, otp: wrongCode } })).status, 400);
    const verified = await auth(path, { payload });
    assert.equal(verified.status, 200);
    assert.deepEqual(await verified.json(), { ok: true });
    assert.equal(verified.headers.getSetCookie().length, 0);
    assert.equal((await auth(path, { payload })).status, 400);
    assert.equal((await auth("/sign-in/email-otp", { payload })).status, 404);
  });

  const beforeSignIn = await db.query("SELECT owner_id FROM lifeinbox.owner_trials WHERE owner_id = $1", [firstOwner.owner_id]);
  assert.equal(beforeSignIn.rowCount, 0, "Email verification alone must not start the trial");
  let firstSession = await signIn(first);
  const secondSession = await signIn(second);
  const afterSignIn = await db.query("SELECT started_at FROM lifeinbox.owner_trials WHERE owner_id = $1", [firstOwner.owner_id]);
  assert.equal(afterSignIn.rowCount, 1, "Successful sign-in must start the trial before the first account request");
  await db.query("DELETE FROM lifeinbox.owner_trials WHERE owner_id = $1", [secondOwner.owner_id]);

  await t.test("protected requests use the authenticated owner and ignore spoofed IDs", async () => {
    const response = await request(`/api/v1/me?ownerId=${secondOwner.owner_id}`, {
      cookie: firstSession,
      headers: { "x-owner-id": secondOwner.owner_id },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const account = await response.json();
    assert.deepEqual(Object.keys(account).sort(), ["createdAt", "ownerId", "trial"]);
    assert.equal(account.ownerId, firstOwner.owner_id);
    assert.equal(account.trial.startedAt, afterSignIn.rows[0].started_at.toISOString());
    assert.equal(account.trial.allowanceBytes, 100);
    assert.equal(account.trial.status, "active");
    const other = await request("/api/v1/me", { cookie: secondSession });
    const otherAccount = await other.json();
    assert.equal(otherAccount.ownerId, secondOwner.owner_id);
    assert.equal(otherAccount.trial.status, "active", "Existing sessions start their trial on the first account request");
    const accountPage = await request("/account", { cookie: firstSession });
    assert.match(await accountPage.text(), /Free trial active/);

    const status = await auth("/get-session", { cookie: firstSession });
    assert.deepEqual(await status.json(), { authenticated: true });
    const stored = await db.query('SELECT count(*)::int AS count FROM auth.session WHERE "userId" = $1', [firstOwner.subject]);
    assert.equal(stored.rows[0].count, 1);
  });

  await t.test("expired sessions fail and logout revokes the stored session", async () => {
    await db.query('UPDATE auth.session SET "expiresAt" = now() - interval \'1 minute\' WHERE "userId" = $1', [firstOwner.subject]);
    assert.equal((await request("/api/v1/me", { cookie: firstSession })).status, 401);
    firstSession = await signIn(first);
    const signedOut = await auth("/sign-out", { payload: {}, cookie: firstSession });
    assert.equal(signedOut.status, 200);
    assert.equal((await request("/api/v1/me", { cookie: firstSession })).status, 401);
  });

  await t.test("password recovery uses an emailed link and revokes prior sessions", async () => {
    firstSession = await signIn(first);
    const queued = await auth("/request-password-reset", { payload: { email: first, redirectTo: "/reset-password" } });
    assert.equal(queued.status, 200);
    const callback = await request((await emailMessage(first, "Reset your LifeInbox password")).link);
    assert.equal(callback.status, 302);
    const location = new URL(callback.headers.get("location"), base);
    assert.equal(location.pathname, "/reset-password");
    const token = location.searchParams.get("token");
    assert.ok(token, "Expected a one-time reset token in the callback");
    const newPassword = randomBytes(24).toString("hex");
    assert.equal((await auth("/reset-password", { payload: { token, newPassword } })).status, 200);
    assert.equal((await request("/api/v1/me", { cookie: firstSession })).status, 401);
    assert.equal((await auth("/sign-in/email", { payload: { email: first, password } })).status, 401);
    firstSession = await signIn(first, newPassword);
    const current = await request("/api/v1/me", { cookie: firstSession });
    assert.equal((await current.json()).ownerId, firstOwner.owner_id);
  });

  const itemsPath = "/api/v1/items";
  const noteDraft = { kind: "note", title: "Private note", noteText: "A private <em>example</em>.", tags: [" Work ", "Work", "Reading"] };
  let notePath;
  let notePage;

  await t.test("notes require a session, validate input and support editing and tag replacement", async () => {
    assert.equal((await request(itemsPath)).status, 401);
    assert.equal((await request("/notes")).status, 307);
    assert.equal((await request(itemsPath, {
      payload: noteDraft, cookie: firstSession, headers: { Origin: "https://untrusted.example" },
    })).status, 403);
    for (const payload of [
      { ...noteDraft, ownerId: secondOwner.owner_id },
      { ...noteDraft, noteText: " " },
      { ...noteDraft, kind: "url" },
      { ...noteDraft, tags: ["invalid,tag"] },
    ]) {
      assert.equal((await request(itemsPath, { payload, cookie: firstSession })).status, 400);
    }
    assert.equal((await request(itemsPath, {
      payload: { ...noteDraft, noteText: "x".repeat(1024 * 1024) }, cookie: firstSession,
    })).status, 413);

    const saved = await request(itemsPath, { payload: noteDraft, cookie: firstSession });
    assert.equal(saved.status, 201);
    assert.equal(saved.headers.get("cache-control"), "no-store");
    const { item } = await saved.json();
    assert.deepEqual(item.tags, ["Reading", "Work"]);
    assert.equal(item.noteText, noteDraft.noteText);
    assert.equal(item.sourceRevision, 1);
    notePath = `${itemsPath}/${item.id}`;
    notePage = `/notes?note=${item.id}`;

    const edited = await request(notePath, {
      method: "PATCH", payload: { title: "Edited note", noteText: "Edited <em>example</em>.", tags: ["Work", "Later"] },
      cookie: firstSession,
    });
    assert.equal(edited.status, 200);
    const update = (await edited.json()).item;
    assert.equal(update.title, "Edited note");
    assert.equal(update.sourceRevision, 2);
    assert.deepEqual(update.tags, ["Later", "Work"]);
    const cleared = await request(notePath, { method: "PATCH", payload: { tags: [] }, cookie: firstSession });
    assert.equal(cleared.status, 200);
    const clearedItem = (await cleared.json()).item;
    assert.deepEqual(clearedItem.tags, []);
    assert.equal(clearedItem.sourceRevision, 2);
    const detail = await request(notePath, { cookie: firstSession });
    assert.equal(detail.status, 200);
    assert.deepEqual((await detail.json()).item, clearedItem);
    const page = await request(notePage, { cookie: firstSession });
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /Save note/);
    assert.match(html, /Edited &lt;em&gt;example&lt;\/em&gt;/);
  });

  await t.test("notes cannot be read, changed or deleted using another owner's session", async () => {
    const response = await request(itemsPath, { cookie: secondSession });
    assert.deepEqual((await response.json()).items, []);
    assert.equal((await request(notePath, { cookie: secondSession })).status, 404);
    assert.equal((await request(notePath, { method: "PATCH", payload: { title: "Wrong owner" }, cookie: secondSession })).status, 404);
    assert.equal((await request(notePath, { method: "DELETE", cookie: secondSession })).status, 404);
    const page = await request(notePage, { cookie: secondSession });
    const html = await page.text();
    assert.match(html, /Note unavailable/);
    assert.doesNotMatch(html, /Edited note/);
    assert.equal((await request(notePath, { cookie: firstSession })).status, 200);
  });

  await t.test("note lists are bounded and exclude other item kinds", async () => {
    await db.query(
      `INSERT INTO lifeinbox.items (owner_id, kind, title, note_text)
       SELECT $1, 'note', 'Note ' || n, 'Fixture' FROM generate_series(1, 20) AS n`,
      [firstOwner.owner_id],
    );
    const { rows: [url] } = await db.query(
      `INSERT INTO lifeinbox.items (owner_id, kind, title, original_url)
       VALUES ($1, 'url', 'A URL', 'https://example.test') RETURNING id`,
      [firstOwner.owner_id],
    );
    const firstPage = await request(itemsPath, { cookie: firstSession }).then((response) => response.json());
    assert.equal(firstPage.items.length, 20);
    assert.equal(firstPage.hasMore, true);
    assert.ok(firstPage.items.every((item) => item.kind === "note" && !("noteText" in item)));
    const secondPage = await request(`${itemsPath}?page=2`, { cookie: firstSession }).then((response) => response.json());
    assert.equal(secondPage.items.length, 1);
    assert.equal(secondPage.hasMore, false);
    assert.equal((await request(`${itemsPath}/${url.id}?kind=note`, { cookie: firstSession })).status, 404);
    assert.equal((await request(`${itemsPath}/invalid`, { cookie: firstSession })).status, 400);
  });

  await t.test("a saved URL survives a failed extraction and only its owner can retry it", async () => {
    const originalUrl = "https://example.org/article?ref=example#section";
    const payload = { kind: "url", originalUrl, title: "A saved link" };
    const saved = await request(itemsPath, { payload, cookie: firstSession });
    assert.equal(saved.status, 201);
    const { item } = await saved.json();
    assert.equal(item.status, "queued");
    assert.equal(item.originalUrl, originalUrl);
    const path = `${itemsPath}/${item.id}`;
    assert.equal((await request(path, { cookie: secondSession })).status, 404);
    assert.equal((await request(`${path}/retry`, { method: "POST", cookie: firstSession })).status, 409);
    await db.query(
      "UPDATE lifeinbox.processing_jobs SET status = 'failed', error_code = 'HTTP_ERROR' WHERE owner_id = $1 AND item_id = $2",
      [firstOwner.owner_id, item.id],
    );
    const detail = await request(path, { cookie: firstSession });
    const failed = (await detail.json()).item;
    assert.equal(failed.status, "failed");
    assert.equal(failed.originalUrl, originalUrl);
    assert.equal(failed.canRetry, true);
    const page = await request(`/links?link=${item.id}`, { cookie: firstSession });
    assert.match(await page.text(), /Retry extraction/);
    assert.equal((await request(`${path}/retry`, { method: "POST", cookie: secondSession })).status, 404);
    assert.equal((await request(`${path}/retry`, { method: "POST", cookie: firstSession })).status, 202);
    assert.equal((await request(path, { method: "DELETE", cookie: firstSession })).status, 204);
    const job = await db.query("SELECT 1 FROM lifeinbox.processing_jobs WHERE owner_id = $1 AND item_id = $2", [firstOwner.owner_id, item.id]);
    assert.equal(job.rowCount, 0);
  });

  let stagedBeforeExpiry;
  await t.test("search is private, validates filters and opens owned saved items", async () => {
    const query = "q=needle%20SearchTag";
    assert.equal((await request(`/api/v1/search?${query}`)).status, 401);
    for (const invalid of ["q=one&q=two", "page=101", "from=2026-02-30", "kind=other", "q=!!!"]) {
      assert.equal((await request(`/api/v1/search?${invalid}`, { cookie: firstSession })).status, 400);
    }
    const created = await request(itemsPath, { cookie: firstSession, payload: {
      kind: "note", title: "Search fixture", noteText: "Owner-specific needle <script>sentinel</script>", tags: ["SearchTag"],
    } });
    assert.equal(created.status, 201);
    const { item } = await created.json();
    const response = await request(`/api/v1/search?${query}`, { cookie: firstSession });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual((await response.json()).items.map((result) => result.id), [item.id]);
    const other = await request(`/api/v1/search?${query}`, { cookie: secondSession });
    assert.deepEqual((await other.json()).items, []);
    const page = await request(`/search?${query}`, { cookie: firstSession });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    const html = await page.text();
    assert.match(html, /Search fixture/);
    assert.match(html, new RegExp(`/notes\\?note=${item.id}`));
    assert.doesNotMatch(html, /<script>sentinel<\/script>/u);
    assert.equal((await request(`/api/v1/items/${item.id}`, { cookie: firstSession, method: "DELETE" })).status, 204);
    assert.deepEqual((await request(`/api/v1/search?${query}`, { cookie: firstSession }).then((result) => result.json())).items, []);
  });

  await t.test("semantic search is optional and keywords work without the local model", async () => {
    const settings = "/api/v1/me/settings";
    const semantic = "/api/v1/search/semantic";
    const search = () => request(semantic, { cookie: firstSession, payload: { q: "find something by meaning" } });
    const toggle = (enabled) => request(settings, { cookie: firstSession, method: "PATCH", payload: { semanticSearchEnabled: enabled } });
    assert.equal((await request(semantic, { payload: { q: "meaning" } })).status, 401);
    assert.equal((await search()).status, 403);
    assert.equal((await toggle(true)).status, 200);
    assert.equal((await search()).status, 503);
    assert.equal((await request("/api/v1/search?q=edited", { cookie: firstSession })).status, 200);
    assert.deepEqual(await request(settings, { cookie: secondSession }).then((response) => response.json()), {
      semanticSearch: { enabled: false, indexed: 0, pending: 0, failed: 0 },
      externalAiEnabled: false, aiMetadataAvailable: true, aiMetadataProvider: "groq", aiMetadataConsentProvider: null,
    });
    assert.equal((await toggle(false)).status, 200);
    assert.equal((await search()).status, 403);
  });

  await t.test("optional AI drafts require explicit review and preserve existing tags", async () => {
    const created = await request(itemsPath, { cookie: firstSession, payload: {
      kind: "note", title: "Existing title", noteText: "A note about receipts.", tags: ["Keep"],
    } });
    assert.equal(created.status, 201);
    const id = (await created.json()).item.id;
    const path = `/api/v1/items/${id}/metadata`;
    const toggle = (payload) => request("/api/v1/me/settings", { cookie: firstSession, method: "PATCH", payload });
    assert.equal((await request(path, { cookie: secondSession })).status, 404);
    assert.equal((await request(path, { cookie: firstSession, method: "POST" })).status, 403);
    assert.equal((await toggle({ externalAiEnabled: true, aiMetadataProvider: "openai" })).status, 409);
    assert.equal((await request(path, { cookie: firstSession, method: "POST" })).status, 403);
    assert.equal((await toggle({ externalAiEnabled: true, aiMetadataProvider: "groq" })).status, 200);
    const queued = await request(path, { cookie: firstSession, method: "POST" });
    assert.equal(queued.status, 202);
    const { job } = await queued.json();
    await db.query(`UPDATE lifeinbox.ai_metadata_jobs SET status='ready', draft=$3::jsonb, generated_at=clock_timestamp()
      WHERE owner_id=$1 AND item_id=$2`, [firstOwner.owner_id, id, JSON.stringify({ title: "Suggested title", summary: "Suggested summary", tags: ["AI"] })]);
    assert.equal((await request(`/api/v1/items/${id}`, { cookie: firstSession }).then((response) => response.json())).item.title, "Existing title");
    const payload = { requestId: job.requestId, title: null, summary: "Reviewed receipts summary", tags: ["Reviewed"] };
    assert.equal((await request(path, { method: "PATCH", cookie: secondSession, payload })).status, 404);
    const applied = await request(path, { method: "PATCH", cookie: firstSession, payload });
    assert.equal(applied.status, 200);
    const approved = (await applied.json()).item;
    assert.equal(approved.title, "Existing title");
    assert.deepEqual(approved.tags, ["Keep", "Reviewed"]);
    const search = await request("/api/v1/search?q=receipts+summary", { cookie: firstSession });
    assert.equal((await search.json()).items[0].id, id);
    assert.equal((await toggle({ externalAiEnabled: false })).status, 200);
    assert.equal((await request(path, { cookie: firstSession }).then((response) => response.json())).item.summary, payload.summary);
    assert.equal((await request(`/api/v1/items/${id}`, { method: "DELETE", cookie: firstSession })).status, 204);
  });

  await t.test("an expired trial keeps the account available and reports why it ended", async () => {
    const reserved = await request("/api/v1/uploads", {
      cookie: firstSession, payload: { filename: "unfinished.txt", mime: "text/plain", sizeBytes: 4 },
    });
    assert.equal(reserved.status, 201);
    stagedBeforeExpiry = (await reserved.json()).id;
    const staged = await request(`/api/v1/uploads/${stagedBeforeExpiry}`, {
      method: "PUT", cookie: firstSession, headers: { "Content-Type": "text/plain" }, body: "test",
    });
    assert.equal(staged.status, 204);
    await db.query(
      `UPDATE lifeinbox.owner_trials SET started_at = now() - interval '168 hours', deadline = now()
       WHERE owner_id = $1`,
      [firstOwner.owner_id],
    );
    const response = await request("/api/v1/me", { cookie: firstSession });
    assert.equal(response.status, 200);
    const { trial } = await response.json();
    assert.equal(trial.status, "ended");
    assert.equal(trial.endReason, "time");
    assert.equal(trial.endedAt, trial.deadline);
    const finalized = await request(`/api/v1/items/${stagedBeforeExpiry}/files/complete`, {
      cookie: firstSession, method: "POST",
    });
    assert.equal(finalized.status, 403);
    assert.deepEqual(await finalized.json(), { code: "TRIAL_ENDED" });
    assert.equal((await request(`/api/v1/items/${stagedBeforeExpiry}/files`, { cookie: firstSession })).status, 404);
    const page = await request("/account", { cookie: firstSession });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Free trial ended/);
  });

  await t.test("expiry prevents new notes and edits but allows reading and deleting existing notes", async () => {
    const denied = await request(itemsPath, { payload: noteDraft, cookie: firstSession });
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { code: "TRIAL_ENDED" });
    const link = await request(itemsPath, { payload: { kind: "url", originalUrl: "https://example.org" }, cookie: firstSession });
    assert.equal(link.status, 403);
    assert.deepEqual(await link.json(), { code: "TRIAL_ENDED" });
    const edit = await request(notePath, { method: "PATCH", payload: { title: "Expired edit" }, cookie: firstSession });
    assert.equal(edit.status, 403);
    assert.deepEqual(await edit.json(), { code: "TRIAL_ENDED" });
    assert.equal((await request(notePath, { cookie: firstSession })).status, 200);
    const page = await request(notePage, { cookie: firstSession });
    const html = await page.text();
    assert.match(html, /Delete note/);
    assert.doesNotMatch(html, /Save note/);
    assert.equal((await request(notePath, { method: "DELETE", cookie: firstSession })).status, 204);
    assert.equal((await request(notePath, { cookie: firstSession })).status, 404);
  });

  await t.test("private uploads reserve quota, validate bytes, finalize once and reconcile deletion", async (uploadTest) => {
    const data = Buffer.from("x".repeat(100));
    const upload = (sizeBytes, filename = "private.txt", mime = "text/plain") =>
      request("/api/v1/uploads", { cookie: secondSession, payload: { filename, mime, sizeBytes } });
    const write = (id, body, mime = "text/plain", cookie = secondSession) =>
      request(`/api/v1/uploads/${id}`, { cookie, body, method: "PUT", headers: { "Content-Type": mime } });
    const complete = (id, cookie = secondSession) =>
      request(`/api/v1/items/${id}/files/complete`, { cookie, method: "POST" });
    const state = async () => (await request("/api/v1/me", { cookie: secondSession }).then((response) => response.json())).trial;
    const runCleanup = () => runWorker("upload-worker");

    const createdNote = await request(itemsPath, { cookie: secondSession, payload: {
      kind: "note", title: "Snapshot title", noteText: "Export this note.", tags: ["Archive"],
    } });
    assert.equal(createdNote.status, 201);
    const { item: exportNote } = await createdNote.json();
    await db.query("UPDATE lifeinbox.items SET summary=$3 WHERE owner_id=$1 AND id=$2",
      [secondOwner.owner_id, exportNote.id, "Reviewed summary"]);
    await db.query("INSERT INTO lifeinbox.items (owner_id, kind, title, note_text) VALUES ($1, 'note', 'Private first-owner item', 'Other owner body')",
      [firstOwner.owner_id]);

    assert.equal((await request("/files", { cookie: secondSession })).status, 200);
    assert.equal((await upload(101)).status, 413);
    assert.equal((await upload(5, "../private.txt")).status, 400);
    const spoof = await upload(5, "spoof.png", "image/png");
    assert.equal(spoof.status, 201);
    const { id: spoofId } = await spoof.json();
    assert.equal((await write(spoofId, Buffer.from("hello"), "image/png")).status, 400);
    assert.equal(objects.size, 1, "A spoofed file must not reach storage");
    for (let index = 0; index < 2; index++) assert.equal(await runCleanup(), 0);
    assert.equal(objects.size, 0, "Cleanup must remove the upload that missed the trial deadline");
    assert.equal((await state()).reservedBytes, 0);

    const reservations = await Promise.all([upload(data.length), upload(data.length)]);
    assert.deepEqual(reservations.map((response) => response.status).sort(), [201, 409]);
    const { id } = await reservations.find((response) => response.status === 201).json();
    const path = `/api/v1/items/${id}/files`;
    assert.equal((await write(id, data, "text/plain", firstSession)).status, 404);
    assert.equal((await complete(id)).status, 409);
    assert.equal((await write(id, data)).status, 204);
    assert.equal(objects.size, 1);
    assert.equal((await request(path, { cookie: secondSession })).status, 404);
    assert.equal((await request(path, { cookie: firstSession })).status, 404);
    assert.equal((await complete(id, firstSession)).status, 404);
    const finalized = await Promise.all([complete(id), complete(id)]);
    assert.deepEqual(finalized.map((response) => response.status).sort(), [200, 201]);
    const metadata = (await request(path, { cookie: secondSession }).then((response) => response.json())).files[0];
    assert.equal(metadata.filename, "private.txt");
    assert.equal(metadata.sizeBytes, 100);
    assert.equal(metadata.status, "queued");
    assert.equal(metadata.textPreview, null);
    assert.ok(!("objectKey" in metadata));
    const atCap = await state();
    assert.equal(atCap.confirmedBytes, 100);
    assert.equal(atCap.reservedBytes, 0);
    assert.equal(atCap.endReason, "storage");
    const download = `/api/v1/files/${id}/download`;
    assert.equal((await request(download)).status, 401);
    assert.equal((await request(download, { cookie: firstSession })).status, 404);
    const original = await request(download, { cookie: secondSession });
    assert.equal(original.status, 303);
    assert.equal(original.headers.get("cache-control"), "no-store");
    const originalUrl = new URL(original.headers.get("location"));
    assert.equal(originalUrl.searchParams.get("X-Amz-Expires"), "60");
    assert.match(originalUrl.searchParams.get("response-content-disposition"), /attachment; filename="private\.txt"/);
    assert.deepEqual(Buffer.from(await (await fetch(originalUrl)).arrayBuffer()), data);
    assert.equal((await upload(1)).status, 403);
    assert.equal((await write(id, Buffer.from("y".repeat(100)))).status, 204);
    assert.deepEqual([...objects.values()], [data]);
    const { rowCount } = await db.query(
      "SELECT 1 FROM lifeinbox.processing_jobs WHERE owner_id = $1 AND item_id = $2 AND kind = 'file_extract'",
      [secondOwner.owner_id, id],
    );
    assert.equal(rowCount, 1);

    const retryPath = `/api/v1/items/${id}/retry`;
    const readFile = async () => (await request(path, { cookie: secondSession }).then((response) => response.json())).files[0];
    failRead = true;
    assert.equal(await runWorker("file-worker"), 0);
    assert.equal((await readFile()).status, "queued");
    await db.query(
      `UPDATE lifeinbox.processing_jobs SET attempt = 2, available_at = clock_timestamp()
       WHERE owner_id = $1 AND item_id = $2 AND kind = 'file_extract'`, [secondOwner.owner_id, id],
    );
    assert.equal(await runWorker("file-worker"), 0);
    const failed = await readFile();
    assert.equal(failed.status, "failed");
    assert.equal(failed.errorCode, "FILE_STORAGE_UNAVAILABLE");
    assert.equal(failed.canRetry, true);
    assert.equal((await request(retryPath, { method: "POST", cookie: firstSession })).status, 404);
    assert.equal((await request(retryPath, { method: "POST", cookie: secondSession })).status, 202);
    assert.equal((await request(retryPath, { method: "POST", cookie: secondSession })).status, 409);
    failRead = false;
    assert.equal(await runWorker("file-worker"), 0);
    const extracted = await readFile();
    assert.equal(extracted.status, "succeeded");
    assert.equal(extracted.textPreview, data.toString());
    assert.equal(extracted.canRetry, false);
    assert.equal((await request(path, { cookie: firstSession })).status, 404);
    const filesPage = await request("/files", { cookie: secondSession });
    assert.match(await filesPage.text(), /Extracted text preview/);
    const filePage = await request(`/files?file=${id}`, { cookie: secondSession });
    assert.match(await filePage.text(), /private\.txt/);
    const otherFilePage = await request(`/files?file=${id}`, { cookie: firstSession });
    assert.equal(otherFilePage.status, 404);
    assert.equal((await state()).confirmedBytes, data.length);

    await uploadTest.test("the owner can export after trial expiry, retry storage failures, and download a consistent snapshot", async () => {
      const exportsPath = "/api/v1/exports";
      const create = () => request(exportsPath, { method: "POST", cookie: secondSession });
      assert.equal((await request(exportsPath, { method: "POST" })).status, 401);
      assert.equal((await request(exportsPath, { method: "POST", cookie: secondSession, headers: { Origin: "https://example.test" } })).status, 403);
      const queued = await Promise.all([create(), create()]);
      assert.deepEqual(queued.map((response) => response.status), [202, 202]);
      const requests = await Promise.all(queued.map((response) => response.json()));
      const exportId = requests[0].export.id;
      assert.equal(requests[1].export.id, exportId);
      const statusPath = `${exportsPath}/${exportId}`;
      const exportStatus = () => request(statusPath, { cookie: secondSession }).then((response) => response.json()).then((result) => result.export);
      const downloadPath = `${statusPath}/download`;
      assert.equal((await request(statusPath, { cookie: firstSession })).status, 404);
      assert.equal((await request(downloadPath, { cookie: firstSession })).status, 404);
      assert.equal((await request(downloadPath, { cookie: secondSession })).status, 409);
      failRead = true;
      try { assert.equal(await runWorker("export-worker"), 0); }
      finally { failRead = false; }
      assert.equal((await exportStatus()).status, "queued");
      const scopedId = [secondOwner.owner_id, exportId];
      await db.query("UPDATE lifeinbox.account_exports SET available_at=clock_timestamp() WHERE owner_id=$1 AND id=$2", scopedId);
      beforeRead = async () => {
        await db.query("UPDATE lifeinbox.items SET title='Later edit' WHERE owner_id=$1 AND id=$2", [secondOwner.owner_id, exportNote.id]);
      };
      try { assert.equal(await runWorker("export-worker"), 0); }
      finally { beforeRead = undefined; }
      const ready = await exportStatus();
      assert.equal(ready.status, "ready");
      assert.ok(ready.snapshotAt && ready.expiresAt && !("objectKey" in ready));
      assert.equal((await create()).status, 200);
      assert.equal((await request(downloadPath, { cookie: firstSession })).status, 404);
      const exportDownload = await request(downloadPath, { cookie: secondSession });
      assert.equal(exportDownload.status, 303);
      const zipResponse = await fetch(exportDownload.headers.get("location"));
      assert.equal(zipResponse.status, 200);
      const zip = new AdmZip(Buffer.from(await zipResponse.arrayBuffer()));
      const items = JSON.parse(zip.readAsText("metadata/items.json"));
      const tags = JSON.parse(zip.readAsText("metadata/tags.json"));
      const account = JSON.parse(zip.readAsText("metadata/account.json"));
      const note = items.find((item) => item.id === exportNote.id);
      assert.equal(note.title, "Snapshot title");
      assert.equal(note.noteText, "Export this note.");
      assert.equal(note.summary, "Reviewed summary");
      assert.equal(tags.find((tag) => tag.id === note.tagIds[0]).name, "Archive");
      assert.ok(!items.some((item) => item.title === "Private first-owner item"));
      assert.deepEqual(Object.keys(account).sort(), ["formatVersion", "settings", "snapshotAt"]);
      const file = items.find((item) => item.id === id);
      assert.match(file.originalFile.path, /\/private\.txt$/);
      assert.deepEqual(zip.readFile(file.originalFile.path), data);
      assert.ok(!JSON.stringify(items).includes("objectKey"));

      await db.query("UPDATE lifeinbox.account_exports SET expires_at=clock_timestamp() - interval '1 second' WHERE owner_id=$1 AND id=$2", scopedId);
      await db.query("UPDATE lifeinbox.export_objects SET cleanup_after=clock_timestamp() WHERE owner_id=$1 AND export_id=$2", scopedId);
      assert.equal((await exportStatus()).status, "expired");
      assert.equal((await request(downloadPath, { cookie: secondSession })).status, 410);
      failDelete = true;
      try { assert.equal(await runWorker("export-worker"), 1); }
      finally { failDelete = false; }
      await db.query("UPDATE lifeinbox.export_objects SET cleanup_after=clock_timestamp() WHERE owner_id=$1 AND export_id=$2", scopedId);
      for (let attempt = 0; attempt < 2; attempt += 1) assert.equal(await runWorker("export-worker"), 0);
      assert.equal((await db.query("SELECT 1 FROM lifeinbox.export_objects WHERE owner_id=$1 AND export_id=$2", scopedId)).rowCount, 0);
      assert.deepEqual([...objects.values()], [data]);
    });

    assert.equal((await request(path, { method: "DELETE", cookie: firstSession })).status, 404);
    assert.equal((await request(path, { method: "DELETE", cookie: secondSession })).status, 202);
    assert.equal((await request(path, { cookie: secondSession })).status, 404);
    assert.equal((await request(download, { cookie: secondSession })).status, 404);
    failDelete = true;
    assert.equal(await runCleanup(), 1);
    assert.equal((await state()).confirmedBytes, 100);
    failDelete = false;
    await db.query("UPDATE lifeinbox.upload_reservations SET cleanup_after = now() WHERE owner_id = $1 AND id = $2",
      [secondOwner.owner_id, id]);
    assert.equal(await runCleanup(), 0);
    assert.equal(objects.size, 0);
    const cleared = await state();
    assert.equal(cleared.confirmedBytes, 0);
    assert.equal(cleared.endReason, "storage");
  });

  await t.test("account deletion revokes every session and resumes private cleanup after storage fails", async () => {
    const email = `disposable-${randomUUID()}@example.test`;
    const { subject, owner_id: ownerId } = await register(email);
    assert.equal((await request((await emailMessage(email, "Verify your LifeInbox email")).link)).status, 302);
    const cookie = await signIn(email);
    const anotherSession = await signIn(email);
    const ownerKey = [ownerId];
    const deletion = (payload, options = {}) => request("/api/v1/me", { method: "DELETE", cookie, payload, ...options });
    const confirmed = { confirmation: "DELETE", password };
    const note = await request(itemsPath, { cookie, payload: {
      kind: "note", title: "Disposable note", noteText: "Test data.", tags: ["Disposable tag"],
    } });
    assert.equal(note.status, 201);
    const upload = async (filename) => {
      const response = await request("/api/v1/uploads", { cookie, payload: { filename, sizeBytes: 4 } });
      assert.equal(response.status, 201);
      const { id } = await response.json();
      assert.equal((await request(`/api/v1/uploads/${id}`, { method: "PUT", cookie, body: "test",
        headers: { "Content-Type": "text/plain" } })).status, 204);
      return id;
    };
    const original = await upload("disposable.txt");
    assert.equal((await request(`/api/v1/items/${original}/files/complete`, { method: "POST", cookie })).status, 201);
    const exportRequest = await request("/api/v1/exports", { method: "POST", cookie });
    assert.equal(exportRequest.status, 202);
    const { export: archive } = await exportRequest.json();
    assert.equal(await runWorker("export-worker"), 0);
    assert.equal((await request(`/api/v1/exports/${archive.id}/download`, { cookie })).status, 303);
    const archivePath = [...objects.keys()].find((key) => key.startsWith("/private-test/exports/"));
    assert.ok(archivePath);
    multipartUploads.set(archivePath, randomUUID());
    multipartUploads.set(archivePath + ".another-key", randomUUID());
    const staged = await upload("in-flight.txt");
    await db.query("UPDATE lifeinbox.upload_reservations SET state='writing', cleanup_after=now() + interval '15 minutes' WHERE owner_id=$1 AND id=$2",
      [ownerId, staged]);
    assert.equal(objects.size, 3);
    assert.equal((await auth("/request-password-reset", {
      payload: { email, redirectTo: `${base}/reset-password` }, headers: { "x-lifeinbox-test-ip": "192.0.2.37" },
    })).status, 200);
    await emailMessage(email, "Reset your LifeInbox password");

    assert.equal((await deletion(confirmed, { cookie: undefined })).status, 401);
    assert.equal((await deletion(confirmed, { headers: { Origin: "https://example.test" } })).status, 403);
    assert.equal((await deletion({ ...confirmed, confirmation: "delete" })).status, 400);
    const wrong = await deletion({ ...confirmed, password: "deliberately wrong" });
    assert.equal(wrong.status, 400);
    assert.equal((await wrong.json()).code, "INVALID_PASSWORD");
    await db.query("UPDATE lifeinbox.account_deletion_limits SET attempts = 5 WHERE owner_id=$1", ownerKey);
    assert.equal((await deletion(confirmed)).status, 429);
    await db.query("UPDATE lifeinbox.account_deletion_limits SET window_start=now() - interval '16 minutes' WHERE owner_id=$1", ownerKey);
    const accepted = await deletion(confirmed);
    assert.equal(accepted.status, 202);
    assert.ok(accepted.headers.getSetCookie().some((value) => value.includes("session_token=") && value.includes("Max-Age=0")));
    assert.equal((await deletion(confirmed)).status, 401);
    assert.equal((await request("/api/v1/me", { cookie: anotherSession })).status, 401);
    assert.equal((await request(`/api/v1/files/${original}/download`, { cookie: anotherSession })).status, 401);
    assert.ok(!(await auth("/sign-in/email", { payload: { email, password } })).ok);
    assert.equal((await db.query('SELECT 1 FROM auth."session" WHERE "userId"=$1', [subject])).rowCount, 0);
    await assert.rejects(db.query(
      `INSERT INTO auth."session" (id, token, "expiresAt", "updatedAt", "userId")
       VALUES ($1,$2,now()+interval '1 hour',now(),$3)`, [randomUUID(), randomUUID(), subject],
    ), { code: "23514" });

    failDelete = true;
    try { assert.equal(await runWorker("deletion-worker"), 1); }
    finally { failDelete = false; }
    const { rows: [paused] } = await db.query("SELECT status, failures FROM lifeinbox.account_deletions WHERE owner_id=$1", ownerKey);
    assert.deepEqual(paused, { status: "queued", failures: 1 });
    assert.equal((await db.query('SELECT 1 FROM auth."user" WHERE id=$1', [subject])).rowCount, 1);
    assert.equal(objects.size, 3);
    await db.query("UPDATE lifeinbox.account_deletions SET available_at=now() WHERE owner_id=$1", ownerKey);
    for (let n = 0; n < 3; n += 1) assert.equal(await runWorker("deletion-worker"), 0);
    assert.equal(objects.size, 1, "An in-flight object must remain tracked during its write window");
    assert.equal((await db.query("SELECT 1 FROM lifeinbox.account_deletion_objects WHERE owner_id=$1", ownerKey)).rowCount, 1);
    await db.query("UPDATE lifeinbox.account_deletion_objects SET remove_after=now() WHERE owner_id=$1", ownerKey);
    await db.query("UPDATE lifeinbox.account_deletions SET available_at=now() WHERE owner_id=$1", ownerKey);
    assert.equal(await runWorker("deletion-worker"), 0);
    assert.equal(await runWorker("deletion-worker"), 0);
    assert.equal(objects.size, 0);
    assert.ok(!multipartUploads.has(archivePath));
    assert.ok(multipartUploads.delete(archivePath + ".another-key"));
    for (const table of ["account_deletions", "account_deletion_objects", "items", "tags", "account_exports", "owner_identities", "upload_reservations", "owner_trials"]) {
      assert.equal((await db.query(`SELECT 1 FROM lifeinbox.${table} WHERE owner_id=$1`, ownerKey)).rowCount, 0);
    }
    assert.equal((await db.query("SELECT 1 FROM lifeinbox.owners WHERE id=$1", ownerKey)).rowCount, 0);
    assert.equal((await db.query('SELECT 1 FROM auth."user" WHERE id=$1', [subject])).rowCount, 0);
    assert.equal((await db.query('SELECT 1 FROM auth."account" WHERE "userId"=$1', [subject])).rowCount, 0);
    assert.equal((await db.query("SELECT 1 FROM auth.verification WHERE value=$1 OR identifier=$2",
      [subject, `email-verification-otp-${email}`])).rowCount, 0);
    assert.equal((await request("/api/v1/me", { cookie: secondSession })).status, 200);
  });

  await t.test("missing and inactive owners fail closed", async () => {
    await db.query("DELETE FROM lifeinbox.owner_identities WHERE provider = $1 AND subject = $2", ["better-auth", secondOwner.subject]);
    assert.equal((await request("/api/v1/me", { cookie: secondSession })).status, 403);
    const signInWithoutOwner = await auth("/sign-in/email", { payload: { email: second, password } });
    assert.ok(!signInWithoutOwner.ok, "A missing owner must prevent a new session");
    assert.equal(signInWithoutOwner.headers.getSetCookie().length, 0);
    await db.query("UPDATE lifeinbox.owners SET active = false WHERE id = $1", [firstOwner.owner_id]);
    assert.equal((await request("/api/v1/me", { cookie: firstSession })).status, 403);
  });

  await t.test("the owner trigger rolls back with an uncommitted auth insert", async () => {
    const subject = randomUUID();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO auth."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
         VALUES ($1, 'Rollback test', $2, false, now(), now())`,
        [subject, `rollback-${subject}@example.test`],
      );
      const mapping = await client.query("SELECT owner_id FROM lifeinbox.owner_identities WHERE subject = $1", [subject]);
      assert.equal(mapping.rowCount, 1);
      await client.query("ROLLBACK");
      assert.equal((await db.query('SELECT id FROM auth."user" WHERE id = $1', [subject])).rowCount, 0);
      assert.equal((await db.query("SELECT owner_id FROM lifeinbox.owner_identities WHERE subject = $1", [subject])).rowCount, 0);
      assert.equal((await db.query("SELECT id FROM lifeinbox.owners WHERE id = $1", [mapping.rows[0].owner_id])).rowCount, 0);
    } finally {
      client.release(true);
    }
  });

  await t.test("recovery requests use the PostgreSQL-backed rate limit", async () => {
    const headers = { "x-lifeinbox-test-ip": `10.${randomBytes(3).join(".")}` };
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await auth("/request-password-reset", {
        payload: { email: `unknown-${randomUUID()}@example.test`, redirectTo: "/reset-password" },
        headers,
      });
      assert.equal(response.status, 200);
    }
    const limited = await auth("/request-password-reset", {
      payload: { email: `limited-${randomUUID()}@example.test`, redirectTo: "/reset-password" },
      headers,
    });
    assert.equal(limited.status, 429);
  });

  if (testBrowser) await t.test("two browser accounts can capture, retrieve and delete without sharing data", async () => {
    const { runBrowserAcceptance } = await import("./browser-flow.mjs");
    await runBrowserAcceptance({ base, storageOrigin: storageEnv.S3_ENDPOINT, emailMessage, password, runWorker });
  });
});
