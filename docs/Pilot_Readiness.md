# LifeInbox pilot readiness

## Verification

| Area | Check |
|---|---|
| CI | Run lint, typecheck, URL and file extraction tests, the production build, and the shell smoke test. Apply every migration to the disposable PostgreSQL service before database and HTTP tests. |
| Browser | The CI browser uses two fresh accounts, a loopback inbox, and a 390px viewport. It exercises sign-up, verification, sign-in, note capture, search isolation, private downloads, export, and deletion confirmation. |
| Security and recovery | Use the database and authenticated HTTP suites for revoked sessions, two-owner isolation, AI consent changes, trial and quota races, interrupted work, duplicate jobs, stale leases, and storage retries. Run URL and file extraction fixtures for unsafe destinations, malformed inputs, and bounded extraction. |
| Restore drill | CI dumps the synthetic PostgreSQL integration database, restores it into a separate empty database, and compares the pgvector extension, migration history, identity records, item content, and export and deletion state. |

To run the browser check locally, use the dedicated database described in the [README](../README.md#postgresql-integration-tests), install Chromium with `npx playwright install chromium`, set `LIFEINBOX_TEST_BROWSER=1`, and run `npm run test:auth`. To use an installed Chrome instead, set `LIFEINBOX_TEST_BROWSER_CHANNEL=chrome`. The test uses a temporary browser profile and local fixtures.

## Workers and operations

Start the web process and the URL, file extraction, upload cleanup, embedding, export, and deletion workers. Prepare the pinned semantic model before starting the embedding worker. Start the metadata worker when a provider is configured. The commands are listed in the [README](../README.md#scripts).

One web process and one instance of each worker can open up to 25 database connections. The web pool allows 10, the deletion worker allows three, and each of the other six workers allows two. Budget for the migration process, monitoring, and overlap during restarts. Test production-sized originals and exports against the selected host’s request, memory, and time limits.

Use `npm run ops:queues` to inspect due counts, the age of the oldest due job, running jobs, expired leases, and failed jobs. Compare counts over time because some failure rows stay visible after the incident. Check process health alongside queue age to detect a stopped worker before jobs accumulate. A failed account deletion needs an operator to investigate and resume it with `npm run worker:deletions -- --retry-failed`.

Configure telemetry to collect aggregate queue health, request errors, job duration, storage errors, and email delivery signals. Keep session credentials, signed links, item content, prompts, and verification codes out of logs and pilot feedback exports.

## Data retention

Trial expiry stops new capture and content edits. Existing items remain available to view, download, export, and delete. Original files remain private and download links expire within 60 seconds. Upload reservations expire after 15 minutes, and cleanup releases quota once storage confirms the object is gone. Export archives remain available for 24 hours after completion. Export cleanup removes expired archives and aborts incomplete multipart uploads. Account deletion revokes access immediately and keeps cleanup references until storage removal is verified. The pilot environment needs an approved backup retention policy and a restore procedure that preserves deletions requested after the backup was taken.

## Checks before inviting users

1. Approve the hosting combination, pilot cohort and operator. Set the retention and backup policy, post-trial handling, and the goals for recovery time and acceptable data loss.
2. Configure a separate pilot environment with HTTPS, verified Resend sending, a PostgreSQL instance with pgvector, and a private R2 bucket. Give services access only to that environment and scope storage credentials to its bucket. Verify the upload, signed-download, multipart-abort, and delete operations with synthetic objects.
3. Test a provider backup restore into an isolated environment. Use a matching set of private originals and export objects, reconcile missing keys and pending deletion work, and verify that restored services cannot reach the live bucket. Measure recovery against the approved goals.
4. Run the user journey in the deployed environment with two disposable accounts. Verify email delivery, secure cookies, uploads and OCR, search, private downloads, export, and deletion. Check keyboard and narrow-screen use, and test queue recovery with a stopped worker and a temporary storage failure.
5. Agree on pilot success measures before onboarding. Use the roadmap’s capture, retrieval, and processing outcomes, and review failures and user feedback with the operator. [MVP roadmap](08_Roadmap_MVP.md#3-definition-of-mvp-done)
