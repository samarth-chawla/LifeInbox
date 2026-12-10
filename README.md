# LifeInbox

LifeInbox is a personal information storage and retrieval platform. The web app includes the local shell and an email/password account flow with a stable LifeInbox owner identity.

## Local setup

Use Node.js 24 and npm 11 or newer. Run these commands from the repository root.

```sh
npm ci
npm run dev
```

Open [LifeInbox locally](http://localhost:3000). The shell runs without service credentials or an environment file. Follow the authentication setup below before using the account pages.

## Scripts

| Root command | What it does |
|---|---|
| `npm run dev` | Start the web development server on loopback with hot reload. |
| `npm run lint` | Run the Next.js ESLint rules for the web workspace. |
| `npm run typecheck` | Generate App Router types and run strict TypeScript checks. |
| `npm run build` | Build the web app for production. |
| `npm start` | Serve the production build on loopback. Run the build first. |
| `npm test` | Run the Node.js HTTP smoke test against the app on `127.0.0.1:3000`. Keep either server running in another terminal. |
| `npm run db:migrate` | Apply tracked SQL to the PostgreSQL database in `DATABASE_URL`. |
| `npm run db:auth-schema` | Print SQL from Better Auth's schema generator for the configured database. Review the output before using it as a migration. |
| `npm run test:auth` | Run the HTTP integration tests for authentication, accounts, and notes with a local test inbox. |
| `npm run test:db` | Run the PostgreSQL repository, ownership, and transaction integration tests. |
| `npm run test:links` | Test URL validation, redirect handling, response limits, and HTML extraction with fixtures. |
| `npm run test:files` | Test PDF and TXT extraction and local OCR with synthetic fixtures. |
| `npm run worker:url` | Run the PostgreSQL worker that extracts saved links. |
| `npm run worker:uploads` | Reconcile expired uploads and delete originals queued for removal. |
| `npm run worker:files` | Extract text from saved files and run local OCR. |
| `npm run model:semantic` | Download the pinned embedding model into the local cache. |
| `npm run worker:embeddings` | Index eligible content for owners who enabled semantic search. |
| `npm run worker:metadata` | Generate drafts for owners who opted into AI suggestions and requested one. |
| `npm run worker:exports` | Build account ZIPs and remove expired export objects. |
| `npm run worker:deletions` | Remove data and private objects for confirmed account deletion requests. |
| `npm run ops:queues` | Print aggregate job and cleanup queue health from PostgreSQL. |
| `npm ls --workspaces --depth=0` | Inspect the workspace packages and their direct dependencies. |

Each root application script delegates to `@lifeinbox/web`. To run a command directly, use `npm run <script> --workspace=@lifeinbox/web`.

The root npm override selects a patched `minimatch` range for the lint toolchain. Remove it once the lint dependencies resolve patched versions themselves. [npm advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249)

## Workspaces

| Path | Responsibility |
|---|---|
| `apps/web/` | Next.js App Router, React, strict TypeScript, Tailwind CSS, ESLint and the local HTTP smoke test. This is the only app workspace. |
| `packages/types/` | Private, types-only `@lifeinbox/types` workspace. The shell imports `CaptureKind` to type its capture labels. Future clients can share the same compile-time contract. |
| `docs/` | Product, architecture, security and implementation decisions. |

npm links the workspaces from one root `package-lock.json`. Keeping the web app under `apps/web` allows a native app to be added later without moving the web project. Add shared runtime validation when multiple callers actually need the same client-safe validation rules. TypeScript types alone do not validate runtime input.

## Server and client boundaries

App Router components are server components by default. The auth forms and sign-out button call same-origin HTTP routes. Better Auth configuration, SMTP credentials, PostgreSQL access and owner resolution live under `apps/web/server/` and use `server-only`. Shared packages contain client-safe code and types.

`.env.example` lists blank variable names. Next.js loads environment files from `apps/web/`. Put local values in the ignored `apps/web/.env.local`. Keep secrets out of Git, client components, public assets and `NEXT_PUBLIC_*` variables.

The shell sends `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and a strict cross-origin referrer policy. Auth responses and the reset page use `no-store` and `no-referrer`. Keep verification and reset URLs out of proxy and request logs.

## Authentication setup

Create a dedicated local PostgreSQL database and set these values in `apps/web/.env.local` or the shell before running the app.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string for the LifeInbox database. |
| `BETTER_AUTH_URL` | The exact app origin, such as `http://localhost:3000` for local development. Use the same origin in your browser. Production requires HTTPS. |
| `BETTER_AUTH_SECRET` | A random server secret of at least 32 characters. Generate a fresh one for each environment. |
| `AUTH_SMTP_URL` | The configured `smtp:` or `smtps:` endpoint. Use a local inbox or a third-party SMTP relay. The app requires TLS for external SMTP servers. |
| `AUTH_EMAIL_FROM` | The sender address accepted by the configured mail service. |
| `AUTH_TRUSTED_CLIENT_IP_HEADER` | Optional. Set it only when a trusted ingress overwrites this header and clients cannot reach the app directly. Otherwise Better Auth uses a shared per-route rate-limit bucket. |
| `TRIAL_STORAGE_ALLOWANCE_BYTES` | Positive byte allowance for new trials. Local development defaults to 100 MiB for testing. Set an explicit value before starting new trials in production. |

Run `npm run db:migrate` before registration. The generated SQL creates Better Auth's `auth` schema, including its database rate-limit table. LifeInbox SQL adds the `lifeinbox` schema, stable owners, identity mappings and a trigger on `auth."user"`. The migration runner serializes runs and records checksums. Keep applied files immutable. For a Better Auth upgrade, generate and review a new migration against a disposable copy of the current schema. [Better Auth PostgreSQL](https://better-auth.com/docs/adapters/postgresql) · [Schema generation](https://better-auth.com/docs/concepts/database)

Better Auth handles password hashing, verification, recovery, and cookie sessions. A new sign-up requests a verification email with a link and a six-digit code, then opens `/verify-email`. The address remains filled in if you refresh the page in the same tab. Enter the code within five minutes, or request a fresh email from the verification page. Repeat sign-ups go to sign-in. Users who still need to verify can open email verification from there. The rate-limited sign-up response distinguishes those two destinations. The owner trigger inserts the LifeInbox owner and identity mapping in the transaction that inserts the auth user. Sign-in requires verified email and an active owner. Protected requests revalidate the persisted session, resolve the owner, and call account logic with the LifeInbox owner ID. `GET /api/v1/me` returns `ownerId`, `createdAt`, and `trial`. Missing sessions receive 401, and missing or inactive owners receive 403.

Existing auth records without a valid owner mapping require operator repair. LifeInbox does not recreate an owner from an email address or a browser-provided ID. For production, use a migration role for DDL and grant the runtime role only the schema and table access needed for auth, owner lookup, and the provisioning trigger.

Registration and recovery require working SMTP delivery. Mailpit can capture messages locally, and a transactional SMTP provider can deliver them to a real inbox. For a provider, use its SMTP credentials in a URL such as `smtps://USERNAME:PASSWORD@smtp.example.com:465` and set `AUTH_EMAIL_FROM` to an address the provider authorizes. Percent-encode special characters in the username and password. Keep the credentials in the ignored environment file and restart the development server after changing them.

No production email provider is selected. The app logs delivery failures without email addresses, links or tokens. It never marks an address verified on delivery failure.

## Application SQL

The SQL migration runner applies `003_application_core.sql` after the auth and owner migrations. It creates `items`, `owner_settings`, `tags`, and `item_tags` in the `lifeinbox` schema. Items and tags use owner-qualified keys, and a tag assignment can only reference an item and tag under the same owner. Tag names are trimmed and compared case-sensitively within each owner. Owners without a settings row have external AI disabled.

Server repositories take the resolved LifeInbox owner ID and a PostgreSQL query client. Use the existing pool for individual operations and pass the transaction client to every repository call in a group of writes.

## Trial and storage usage

Apply migration `004_owner_trials.sql` with `npm run db:migrate`. A verified owner's first successful sign-in starts their seven-day trial. An owner already signed in during rollout starts on their first account request. The allowance is fixed for that trial when it starts. The account page and `GET /api/v1/me` report usage, the deadline and the end reason.

Use `withTrialCreation` for new saves and to recheck an upload before finalizing it. The callback runs in a transaction that locks the active owner. Storage usage changes check the deadline and allowance again in PostgreSQL. Phase 6 will add the reservation records, private storage and cleanup that feed those counters.

## Notes

Sign in and select **Open notes** from the account page. Create a note with a title, text, and optional comma-separated tags. Select a saved note to edit or delete it. When a trial ends, saved notes remain available to read and delete. The notes feature uses the existing Phase 2 and Phase 3 migrations.

## Saved links

1. Apply migration `005_url_processing.sql` with `npm run db:migrate`.
2. Start `npm run dev` and `npm run worker:url` in separate terminals. The worker uses the same database by default. Set `URL_WORKER_DATABASE_URL` to use a separate worker credential for that database.
3. Sign in, select **Saved links**, and save a public URL. The link appears immediately. Open it to see the extraction status, extracted text, or a failure message and retry option.

The worker handles public HTML on the default HTTP and HTTPS ports. It validates DNS at each hop, follows up to four redirects, and accepts up to 512 KiB of uncompressed HTML within a 12-second fetch deadline. Compressed responses are skipped. It extracts plain text and metadata without external AI. Run `npm run worker:url -- --once` to check the queue and handle at most one job.

Transient failures receive up to three attempts per run, and eligible failed jobs allow two manual retries. Keep the worker running for retries and expired leases to be processed. Before deploying a worker, restrict its network egress to public web destinations and configure a database role with only the access it needs.

## Private uploads

1. Create a private R2 or S3-compatible bucket for originals. Disable public access and bucket versioning. Use a credential scoped to that bucket with object read, write and delete permissions and permission to distinguish an absent key from an access error.
2. Set `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in the ignored `apps/web/.env.local`. For R2, use its S3 API endpoint and set the region to `auto`. Keep the credentials on the server.
3. Run `npm run db:migrate` to apply migration 006. Run `npm run dev` and `npm run worker:uploads` in separate terminals, then sign in and open **Files**.

PNG, JPEG, WebP, PDF and UTF-8 text are supported. Each file has a 4 MiB default limit. Set `UPLOAD_MAX_BYTES` to change it, up to 20 MiB and within the request size supported by the host. Uploads pass through the app server, so the bucket needs no browser CORS configuration.

Reservations expire after 15 minutes. The worker clears expired reservations and processes deletions. Quota remains charged until the worker confirms that the object is absent. Use `npm run worker:uploads -- --once` to process at most one cleanup entry. Saved originals can be downloaded from **Files** or **Search**.

## File extraction

Run `npm run worker:files` in a separate terminal. It uses the same `DATABASE_URL` and private S3 settings as uploads. Run `npm run worker:files -- --once` to handle at most one ready job. Existing uploads already have jobs, and migration 006 covers the queue and text fields.

The worker reads UTF-8 TXT and PDF text layers. It runs English OCR on PNG, JPEG, WebP, and PDF pages without selectable text. The OCR model is installed with npm and runs locally. Each job allows up to 60 PDF pages, 5 pages requiring OCR, 16 megapixels per uploaded image, 100 seconds of parsing, and 200,000 stored text characters. The Files page shows status and a text preview. Eligible failures can be requeued up to twice. The original remains available in Files if extraction fails or the user's trial expires.

## Keyword search

Run `npm run db:migrate` to apply migration 007. Sign in, open **Search**, and enter a word from a saved note, link, filename, tag, or extracted text. Search matches case-insensitive words across the available fields. Use the type, exact tag, or UTC saved-date filters to narrow results. You can also use filters alone.

Open a result to return to its saved note, link, or file. A saved link also offers its original URL. Files and links are searchable by metadata while extraction is queued or has failed. Completed extracted text becomes searchable as soon as the worker saves it. Search works with external AI disabled and after trial expiry.

## Semantic search

Use a PostgreSQL database with pgvector available and apply migration 008 with `npm run db:migrate`. From the repository root, run `npm run model:semantic` once to download the pinned English BGE model, then run `npm run worker:embeddings` in a separate terminal. Use `npm run worker:embeddings -- --once` to process at most one item. Git ignores the model cache in `apps/web/.embedding-models`. To use a different location, set the same `EMBEDDING_MODEL_CACHE` environment variable for the download, web server, and worker.

Open **Settings** and turn on **Semantic search**. When indexing finishes, open **Search** and select **Meaning**. A note mentioning running shoes can match a query about sneakers. The model processes saved text and queries locally after setup. The worker indexes notes and successful extraction text, up to 48 chunks per item. Turning off semantic search clears the owner's vectors and cancels pending jobs. Keyword search remains available.

## Optional AI metadata

1. Run `npm run db:migrate` from the repository root to apply migrations 009 and 010.
2. In the ignored `apps/web/.env.local`, set `LLM_PROVIDER=groq` and put the Groq key in `LLM_API_KEY`. For OpenAI, use `LLM_PROVIDER=openai` and an OpenAI project key with Responses API access and billing. Leave the provider and key blank to disable suggestions on the server. [Groq API keys](https://console.groq.com/keys) · [OpenAI API keys](https://platform.openai.com/api-keys)
3. Restart `npm run dev`. Run `npm run worker:metadata` in a separate terminal. Use `npm run worker:metadata -- --once` to process at most one job.
4. Sign in, turn on **AI metadata suggestions** in **Settings**, then open **Metadata** on a note or a link or file with extracted text. Choose **Request suggestion**, review or edit the draft, and apply it. Select **Replace saved title** if you want to use the draft title. Applying saves the summary and adds the approved tags to your existing tags.

The Vercel AI SDK sends requests directly to the selected provider using its API key. Each request sends the item's title and up to 6,000 characters of text. There is a limit of ten new requests per owner per UTC day. Turning off AI suggestions removes pending jobs and unapproved drafts. Saved metadata remains available. [Groq data controls](https://console.groq.com/docs/your-data) · [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data)

To switch between Groq and OpenAI, stop the worker, change both environment variables, and restart the app and worker. Users must approve the newly selected provider in **Settings** before requesting another suggestion. Approved metadata stays on the item. The worker never falls back to a different provider.

## Private downloads and account export

Run `npm run db:migrate` to apply migration 011, then restart the app. Choose **Download** in **Files** or **Download original** in **Search**. LifeInbox checks ownership and signs a private link valid for up to 60 seconds.

Run `npm run worker:exports` in a separate terminal. From **Settings**, choose **Export my data**. With the worker running, the export progresses from queued to ready and shows **Download export ZIP**. It includes item content and approved metadata, current extracted text, tag relationships, original files, and settings. It uses the same private R2 or S3 bucket. Archives do not use the trial’s original-upload allowance, and downloads and exports remain available after trial expiry.

Exports contain a consistent database snapshot taken when the worker starts an attempt. Original files are immutable. If a file in the snapshot disappears before it can be copied, the worker retries with a fresh snapshot. The ZIP is available for 24 hours after completion. The worker removes expired archives and cleans up failed attempts. The storage credential also needs to list and abort multipart uploads for archive cleanup. An account can have one pending or downloadable export and request at most three new exports per rolling 24 hours. `npm run worker:exports -- --once` checks for one cleanup and one queued job.

## Account deletion

Run `npm run db:migrate` to apply migration 012, restart the web app, and run `npm run worker:deletions` in a separate terminal. On a verified disposable account, save a note, upload a file, and generate an export. In **Settings**, open **Request account deletion**, enter the current password, and type **DELETE**. The request signs out all sessions and prevents new sign-ins immediately. Cleanup removes originals, staged uploads, and export archives before removing the Better Auth identity and remaining application records. Account deletion also works after trial expiry.

Check for `LifeInbox account deletion complete` in the worker terminal. An upload or export that had started writing can keep cleanup waiting until its write window has passed. Storage errors are retried with backoff. After five consecutive failures, the account stays blocked and the worker keeps its cleanup records. Once the error is fixed, run `npm run worker:deletions -- --retry-failed` to resume those jobs. `--once` processes one step.

Deletion removes active database and storage records. Links already issued can last until their short expiry or until the object is removed. Production backup retention and restore procedures follow the hosting configuration and must be confirmed before release.

## PostgreSQL integration tests

Use a dedicated PostgreSQL database with pgvector available whose name ends in `_test`. In a separate terminal, set `LIFEINBOX_TEST_DATABASE_URL` to that database and set `DATABASE_URL` to the same URL for migration. Run `npm run db:migrate`, then `npm run test:db` for the SQL repository suite. The SQL tests connect directly to PostgreSQL. The semantic ranking fixtures use synthetic vectors.

For `npm run test:auth`, stop any web development server in this checkout first. The suite starts its own loopback Next.js server, SMTP inbox and S3 fixture. It creates disposable accounts and deliberately invalidates sessions and mappings in the test database. Both suites require the dedicated test database. The separate `npm test` command remains the Phase 0 shell smoke test.

See [AGENTS.md](AGENTS.md), the [architecture](docs/03_Architecture_Data_Flow.md), and the [implementation plan](docs/Implementation_Plan.md).

See the [pilot readiness runbook](docs/Pilot_Readiness.md) for browser testing, restore verification, and deployment checks.
