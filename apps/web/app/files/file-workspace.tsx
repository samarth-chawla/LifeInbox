"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatUploadBytes, type SavedFile } from "../../lib/uploads";

const uploadErrors: Record<string, string> = {
  TRIAL_ENDED: "Your trial has ended. You can still delete saved files.",
  UPLOAD_CAPACITY_EXCEEDED: "This file exceeds your available storage.",
  INVALID_FILE_METADATA: "Choose a supported file with a valid filename.",
  INVALID_FILE_CONTENT: "The file contents do not match the selected format.",
  INVALID_FILE_SIZE: "The uploaded size did not match the selected file.",
  FILE_TOO_LARGE: "The file exceeds the upload limit.",
  UPLOAD_NOT_AVAILABLE: "The upload is no longer available. Select the file again.",
  UPLOAD_EXPIRED: "The upload expired. Select the file again.",
  TOO_MANY_UPLOADS: "Too many uploads are waiting. Wait for cleanup and try again.",
  RETRY_UNAVAILABLE: "Extraction cannot be retried right now. Refresh your files for the latest status.",
};

const statusLabels: Record<SavedFile["status"], string> = {
  queued: "Queued for extraction",
  running: "Extracting text",
  succeeded: "Text ready",
  failed: "Extraction failed",
};

const processingErrors: Record<string, string> = {
  FILE_INVALID_CONTENT: "The file is damaged, encrypted, or could not be read.",
  FILE_LIMIT_EXCEEDED: "The file exceeds the processing limits.",
  NO_TEXT: "No readable text was found.",
  FILE_STORAGE_UNAVAILABLE: "The original file could not be read from storage.",
  FILE_EXTRACTION_TIMEOUT: "Text extraction ran out of time.",
};

const primary = "rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-ink disabled:opacity-60";
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

async function checked(response: Response) {
  if (!response.ok) {
    const { code } = await response.json().catch(() => ({}));
    throw new Error(uploadErrors[code] ?? "Could not complete the request. Try again.", { cause: code });
  }
  return response;
}

export function FileWorkspace({ files, selected, canUpload, maxBytes }: {
  files: { items: SavedFile[]; page: number; hasMore: boolean };
  selected: boolean;
  canUpload: boolean;
  maxBytes: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const pending = useRef<{ file: File; title: string; id: string; mime: string } | null>(null);
  const hasPendingExtraction = files.items.some((file) => file.status === "queued" || file.status === "running");

  useEffect(() => {
    if (!hasPendingExtraction || busy) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [hasPendingExtraction, busy, router]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get("file");
    const title = String(data.get("title") ?? "").trim();
    if (!(file instanceof File) || file.size < 1 || file.size > maxBytes) {
      setError(`Choose a file up to ${formatUploadBytes(maxBytes)}.`);
      return;
    }
    setError("");
    setMessage("");
    setBusy("Reserving storage…");
    try {
      const saved = pending.current;
      if (!saved || saved.file.name !== file.name || saved.file.size !== file.size ||
          saved.file.lastModified !== file.lastModified || saved.title !== title) {
        const response = await checked(await fetch("/api/v1/uploads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: file.name, title, mime: file.type, sizeBytes: file.size }),
        }));
        const { id, mime } = await response.json() as { id: string; mime: string };
        pending.current = { file, title, id, mime };
      }
      const reservation = pending.current!;
      setBusy("Uploading…");
      await checked(await fetch(`/api/v1/uploads/${reservation.id}`, {
        method: "PUT", headers: { "Content-Type": reservation.mime }, body: file,
      }));
      setBusy("Saving file…");
      await checked(await fetch(`/api/v1/items/${reservation.id}/files/complete`, { method: "POST" }));
      pending.current = null;
      form.reset();
      setMessage("File saved.");
      if (selected || files.page > 1) router.replace("/files");
      else router.refresh();
    } catch (failure) {
      if (failure instanceof Error &&
          ["INVALID_FILE_CONTENT", "INVALID_FILE_SIZE", "UPLOAD_EXPIRED", "UPLOAD_NOT_FOUND"].includes(String(failure.cause))) {
        pending.current = null;
      }
      setError(failure instanceof Error ? failure.message : "Could not upload the file.");
    } finally {
      setBusy("");
    }
  }

  async function remove(id: string) {
    setBusy("Deleting…");
    setError("");
    setMessage("");
    try {
      await checked(await fetch(`/api/v1/items/${id}/files`, { method: "DELETE" }));
      setConfirmDelete(null);
      setMessage("File removed from your list. Storage is released after cleanup.");
      if (selected) router.replace("/files");
      else if (files.items.length === 1 && files.page > 1) router.replace(`/files?page=${files.page - 1}`);
      else router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not delete the file.");
    } finally {
      setBusy("");
    }
  }

  async function retry(id: string) {
    setBusy("Queueing extraction…");
    setError("");
    setMessage("");
    try {
      await checked(await fetch(`/api/v1/items/${id}/retry`, { method: "POST" }));
      setMessage("Extraction queued.");
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not retry extraction.");
      router.refresh();
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <section aria-labelledby="upload-heading" className="self-start rounded-2xl border border-line bg-paper p-5 shadow-sm sm:p-7">
        <h2 id="upload-heading" className="font-serif text-3xl">Upload a file</h2>
        {canUpload ? (
          <form onSubmit={upload} className="mt-4">
            <fieldset disabled={Boolean(busy)} className="space-y-4">
              <label className="grid gap-2 text-sm font-medium">File
                <input name="file" type="file" required accept=".png,.jpg,.jpeg,.webp,.pdf,.txt"
                  aria-describedby="file-types" onChange={() => { pending.current = null; }}
                  className="w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-panel file:px-3 file:py-2" />
              </label>
              <p id="file-types" className="text-xs text-muted">PNG, JPEG, WebP, PDF, or TXT. Up to {formatUploadBytes(maxBytes)}.</p>
              <label className="grid gap-2 text-sm font-medium">Title (optional)
                <input name="title" maxLength={200} className="rounded-lg border border-line bg-white/70 px-3 py-2.5" />
              </label>
              <button type="submit" className={primary}>{busy || "Upload file"}</button>
            </fieldset>
          </form>
        ) : <p className="mt-4 text-sm text-muted">Your trial has ended. You can still manage saved files.</p>}
        {error && <p role="alert" className="mt-4 text-sm text-red-800">{error}</p>}
        {(message || busy) && <p role="status" className="mt-4 text-sm text-accent">{busy || message}</p>}
      </section>
      <section aria-labelledby="files-heading" className="min-w-0 rounded-2xl border border-line bg-paper p-5 shadow-sm sm:p-7">
        <h2 id="files-heading" className="font-serif text-3xl">Saved files</h2>
        {files.items.length ? (
          <ul className="mt-4 divide-y divide-line">
            {files.items.map((file) => (
              <li key={file.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                <div className="min-w-0">
                  <p className="wrap-break-word font-medium">{file.title}</p>
                  <p className="wrap-break-word text-sm text-muted">{file.filename} · {formatUploadBytes(file.sizeBytes)} · {date.format(new Date(file.createdAt))}</p>
                  <p className={`mt-1 text-sm ${file.status === "failed" ? "text-red-800" : "text-accent"}`}>
                    {statusLabels[file.status]}
                  </p>
                  {file.status === "failed" && file.errorCode && processingErrors[file.errorCode] && (
                    <p className="text-sm text-muted">{processingErrors[file.errorCode]}</p>
                  )}
                  {file.textPreview && (
                    <details className="mt-1 text-sm">
                      <summary className="cursor-pointer text-accent underline">Extracted text preview</summary>
                      <p className="mt-1 whitespace-pre-wrap wrap-break-word text-muted">{file.textPreview}</p>
                    </details>
                  )}
                </div>
                <div className="flex flex-wrap gap-3 text-sm">
                  <a href={`/api/v1/files/${file.id}/download`} className="text-accent underline">Download</a>
                  <Link href={`/items/${file.id}/metadata`} className="text-accent underline">Metadata</Link>
                  {confirmDelete === file.id ? (
                    <>
                      <button type="button" onClick={() => remove(file.id)} disabled={Boolean(busy)} className="font-semibold text-red-800 underline">Delete permanently</button>
                      <button type="button" onClick={() => setConfirmDelete(null)} disabled={Boolean(busy)} className="text-accent underline">Cancel</button>
                    </>
                  ) : <>
                    {file.canRetry && <button type="button" onClick={() => retry(file.id)} disabled={Boolean(busy)} className="font-semibold text-accent underline">Retry extraction</button>}
                    <button type="button" onClick={() => setConfirmDelete(file.id)} disabled={Boolean(busy)} className="text-red-800 underline">Delete</button>
                  </>}
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="mt-4 text-sm text-muted">No files on this page.</p>}
        {(files.page > 1 || files.hasMore) && (
          <nav aria-label="File pages" className="mt-4 flex gap-4 text-sm text-accent underline">
            {files.page > 1 && <Link href={`/files?page=${files.page - 1}`}>Previous</Link>}
            {files.hasMore && <Link href={`/files?page=${files.page + 1}`}>Next</Link>}
          </nav>
        )}
      </section>
    </div>
  );
}
