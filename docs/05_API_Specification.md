# LifeInbox — API Specification

*LifeInbox • Project Documentation*

## 1. Conventions

The application API uses Next.js Route Handlers under `/api/v1`. The routes below are proposed contracts. JSON requests use validated input, and failures use stable error codes, messages and optional field details. Verify Better Auth sessions through the centralized request boundary and resolve the stable LifeInbox owner before calling a service. Check owner and account state before each resource operation. Gate new writes and uploads on the applicable trial or paid entitlement. A client-supplied user ID is never authorization.

## 2. Authentication and Account Settings

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/me` | Return profile, external AI settings, confirmed and reserved bytes, applicable allowance, trial deadline, status, end reason and future upgrade eligibility. |
| GET | `/api/v1/me/settings` | Return `{ semanticSearch: { enabled, indexed, pending, failed }, externalAiEnabled, aiMetadataAvailable, aiMetadataProvider, aiMetadataConsentProvider }`. The provider fields are nullable. |
| PATCH | `/api/v1/me/settings` | Update `{ semanticSearchEnabled }`, revoke AI opt-in with `{ externalAiEnabled: false }`, or enable it with `{ externalAiEnabled: true, aiMetadataProvider }`. Missing server configuration returns `503 AI_UNAVAILABLE`. A different provider from the one shown to the user returns `409 AI_PROVIDER_CHANGED`. |

Better Auth serves sign-up, sign-in, email verification, recovery, sign-out and session operations through its Next.js handler. Application routes use its verified session to resolve a LifeInbox owner. Use current Better Auth documentation when implementing the provider routes.

## 3. Items

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/v1/items` | Manually create an item. Persist an original URL before scheduling safe non-LLM extraction. |
| GET | `/api/v1/items` | List and filter the owner's items. |
| GET | `/api/v1/items/:id` | Read the owned item and processing status. |
| PATCH | `/api/v1/items/:id` | Update allowed content, titles, tags and other editable metadata. Reindex affected fields. |
| DELETE | `/api/v1/items/:id` | Remove access and initiate cleanup of originals and derived data. |

Phase 4 implements text notes. Create with `{ "kind": "note", "title": "...", "noteText": "...", "tags": ["..."] }`. PATCH accepts any subset of `title`, `noteText`, and `tags`. An empty tag array removes all tag assignments. Create and edit return `{ item }` with the saved note and tags. A successful delete returns 204.

The list returns `{ items, page, hasMore }` with 20 note summaries per page, ordered newest first. Use the optional one-based `page` query parameter. Detail returns `{ item }`. A note from another owner or a different item kind is unavailable through the notes API. An ended trial returns `403 TRIAL_ENDED` on create and edit. Read and delete access remains available.

Titles allow up to 200 characters, note text up to 50,000, and each note up to 20 tags of 50 characters each. Tag names are trimmed, case-sensitive, and may not contain commas, which the notes form uses as separators.

Phase 5 adds URL items. Create with `{ "kind": "url", "originalUrl": "https://example.org/article", "title": "Optional title" }`. Creation returns 201 with the saved URL and queued status. Use `GET /api/v1/items?kind=url` for a paginated list of saved links. Detail includes the original URL, status, a safe error code, retry availability, and extracted text and metadata when available. GET and DELETE on an item ID accept an optional `kind` filter. PATCH applies to notes.

`POST /api/v1/items/:id/retry` returns 202 for an eligible owner-scoped URL or file retry and 409 when the current job cannot be retried. Concurrent requests can queue the same failed job only once. Failed extraction preserves the original source.

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/items/:id/metadata` | Return saved item metadata, eligibility and the current draft or job status for the owner. |
| POST | `/api/v1/items/:id/metadata` | Return 202 and queue an explicit suggestion request for a note or a successful extraction. |
| PATCH | `/api/v1/items/:id/metadata` | Apply a reviewed `{ requestId, title, summary, tags }` for the current draft. Pass `title: null` to keep the saved title. Keep existing tags and add approved new tags. |

The review response includes `{ item, enabled, available, canEdit, sourceReady, job }`. A job has a request ID, status, nullable draft, and safe error code. The statuses are `queued`, `running`, `ready`, `failed`, and `applied`. Writes require an active trial and recorded opt-in. Repeated requests for a current queued, running, or ready draft reuse it. The route returns `403 AI_DISABLED` when opt-in is off, `409 AI_SOURCE_NOT_READY` when there is no usable text, `409 AI_STALE_DRAFT` if the source changed before approval, and `429 AI_DAILY_LIMIT` after ten new requests in a UTC day. Revoking opt-in cancels pending work and removes unapproved drafts. Approved summaries are searchable.

## 4. Files

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/v1/uploads` | Reserve space for a new file item. Accept `filename`, `sizeBytes`, optional `mime` and optional `title`. Return 201 with the reserved item `id` and accepted `mime`. |
| PUT | `/api/v1/uploads/:id` | Send the original bytes with the accepted MIME as Content-Type. Validate the size and signature, then write the object to private storage. Return 204 when the bytes are stored. |
| POST | `/api/v1/items/:id/files/complete` | Recheck the reservation and trial. Create the item, charge confirmed bytes and enqueue processing in one transaction. Return 201 with `{ item }`, or 200 for an already finalized upload. |
| GET | `/api/v1/items/:id/files` | Return owner-authorized metadata as `{ files }` once the upload is finalized. |
| DELETE | `/api/v1/items/:id/files` | Remove the file from access and return 202. The cleanup worker releases charged bytes after removing the object. |
| GET | `/api/v1/files/:id/download` | Return a 303 redirect to a short-lived signed download for a finalized original owned by the caller. |

The controlled upload uses the authenticated app origin for all writes. File metadata responses omit storage keys. Insufficient headroom returns `409 UPLOAD_CAPACITY_EXCEEDED`, while trial expiry returns `403 TRIAL_ENDED`.

Finalized file metadata includes `status`, `errorCode`, `canRetry`, and `textPreview`. The preview contains up to 1,200 characters of successfully extracted text. A completed upload or ended trial can still have a pending extraction job.

Distinguish an upload that would exceed remaining capacity from a trial that has ended. Return a stable reason and account-specific limit information. A seven-day deadline or confirmed original bytes reaching the configurable allowance ends the trial, whichever comes first. Show an upgrade prompt while preserving data. Checkout is outside MVP. Download responses use safe filenames and keep underlying objects private. See the [quota accounting rules](04_Database_Schema.md#3-storage-quota-accounting).

## 5. Search

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/search` | Keyword and metadata search over the authenticated owner's saved items. |
| POST | `/api/v1/search/semantic` | Rank the authenticated owner's indexed items by meaning using exact cosine distance. |

Keyword search accepts `q` (up to 120 characters), `kind` (`note`, `url`, `image`, `pdf`, or `document`), `tag` (exact and case-sensitive), `from` and `to` (`YYYY-MM-DD`, inclusive UTC dates), and a one-based `page` from 1 to 100. With keywords, all normalized words must match across the title, tags, approved summary, note body, URL, filename, or current successful extraction. Filters can be used without keywords. A request with neither keywords nor filters returns an empty page. Invalid or repeated parameters return `400 INVALID_SEARCH`.

The response is `{ items, page, hasMore }`, with up to 20 results ordered by relevance and then by saved time and ID. Each result includes `id`, `kind`, `title`, `createdAt`, `tags`, nullable `filename` and `originalUrl`, and a plain-text `snippet` of up to 360 characters. Responses use `Cache-Control: no-store`. Users can open the saved item or original URL and download their original files. Hybrid ranking follows after evaluating both retrieval modes.

Semantic search accepts the same parameters as a JSON object with a required `q`. Results use the keyword response shape with a snippet from the closest chunk per item. Owners opt in via `PATCH /api/v1/me/settings` with `{ "semanticSearchEnabled": true }`. Setting the flag to `false` deletes the semantic index. The route returns `403 SEMANTIC_DISABLED` when opt-in is off and `503 SEMANTIC_UNAVAILABLE` when local inference is unavailable.

## 6. Data Export

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/exports` | Return the owner's latest export as `{ export }`, or `{ export: null }`. |
| POST | `/api/v1/exports` | Queue a complete account export and return 202 with `{ export }`. Reuse a pending or still-downloadable export and return 200 if ready. |
| GET | `/api/v1/exports/:id` | Return the owner's export state, availability and expiry. |
| GET | `/api/v1/exports/:id/download` | Return a 303 redirect to a private download link valid for at most 60 seconds. Return 409 when the export is pending or failed and 410 after expiry. |

Status responses use `{ export: { id, status, createdAt, snapshotAt, expiresAt, errorCode } }`. Status is `queued`, `running`, `ready`, `failed`, or `expired`. Requests for another owner's ID return 404. Up to three new export requests per rolling 24 hours are allowed. Exports remain available after trial expiry.

ZIP format version 1 contains `metadata/items.json`, `metadata/tags.json`, `metadata/account.json`, `originals/<item-id>/<filename>`, and `README.txt`. Items include tag IDs and original file paths, plus saved content and approved metadata. Auth credentials, password hashes, session tokens, object keys and signed URLs are excluded. The worker uses a consistent database snapshot per attempt, retries if an original in that snapshot cannot be read, and makes completed archives available for 24 hours.

## 7. Account Deletion

`DELETE /api/v1/me` accepts `{ password, confirmation: "DELETE" }` from a verified session and same-origin request. It verifies the current Better Auth password. It returns `202 { status: "queued" }` after blocking access, revoking all sessions, and recording the cleanup job in one transaction. Wrong passwords return 400 and attempts beyond five per 15 minutes return 429. Revoked sessions receive 401 on repeat requests. Trial status does not prevent deletion.

The worker verifies removal of private originals, staged uploads, and export archives before deleting the Better Auth identity and application data. Leased jobs resume after interruption, and failed cleanup keeps the records needed for a retry.
