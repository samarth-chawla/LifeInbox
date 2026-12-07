"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { metadataLimits, validateMetadata, type MetadataReview } from "../../../../lib/ai-metadata";

const field = "block w-full rounded-lg border border-line bg-white/70 px-3 py-2.5";
const button = "rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-60";
const errors: Record<string, string> = {
  AI_DAILY_LIMIT: "You’ve reached today’s limit of 10 requests. Try again after midnight UTC.",
  AI_DISABLED: "Enable AI suggestions in Account first.",
  AI_SOURCE_NOT_READY: "Wait for text extraction to finish before requesting a suggestion.",
  AI_STALE_DRAFT: "The item or draft changed. Request a new suggestion.",
  AI_TAG_LIMIT: "This item has room for up to 20 tags. Remove some suggested tags and try again.",
  AI_UNAVAILABLE: "AI suggestions are unavailable on this server.",
  TRIAL_ENDED: "Your trial ended. You can still read saved metadata.",
};

const jobErrors: Record<string, string> = {
  AI_INVALID_OUTPUT: "The AI provider returned a draft LifeInbox couldn’t use. Request a new suggestion.",
  AI_OUTPUT_TRUNCATED: "The AI provider’s draft was cut off. Request a new suggestion.",
  AI_PROVIDER_REJECTED: "The AI provider rejected the request. Check the metadata worker’s configuration before retrying.",
  AI_SOURCE_CHANGED: "The item or your eligibility changed before we could generate a suggestion.",
  AI_TEMPORARY_FAILURE: "LifeInbox couldn’t finish the suggestion after retrying. Try again in a moment.",
};

export function MetadataEditor({ review }: { review: MetadataReview }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { item, job, available, enabled, canEdit, sourceReady } = review;
  const active = job?.status === "queued" || job?.status === "running";

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [active, router]);

  async function update(method: "POST" | "PATCH", payload?: object) {
    setError("");
    setBusy(true);
    try {
      const response = await fetch(`/api/v1/items/${item.id}/metadata`, { method,
        ...(payload && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }) });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setError(errors[data.code] ?? "Could not update metadata. Try again.");
      }
      router.refresh();
    } catch { setError("Could not update metadata. Try again."); }
    finally { setBusy(false); }
  }

  function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const fields = validateMetadata({ title: form.has("useTitle") ? form.get("title") : null,
      summary: form.get("summary"), tags: String(form.get("tags") ?? "").split(",").map((tag) => tag.trim()).filter(Boolean) }, true);
    if (!fields || !job) { setError("Enter a title and summary with up to five valid tags."); return; }
    void update("PATCH", { ...fields, requestId: job.requestId });
  }

  return (
    <section className="space-y-3 border-t border-line pt-5" aria-labelledby="suggestions-title">
      <h2 id="suggestions-title" className="text-xl font-semibold">AI metadata suggestions</h2>
      {available && !enabled && <p className="text-sm">Enable AI suggestions in <Link href="/account" className="text-accent underline">Account</Link>.</p>}
      {!available && <p className="text-sm">AI suggestions are unavailable on this server.</p>}
      {enabled && !sourceReady && <p className="text-sm">Suggestions need saved or successfully extracted text.</p>}
      {active && <p role="status" className="text-sm">{job.status === "queued" ? "Suggestion queued…" : "Generating suggestion…"}</p>}
      {job?.status === "failed" && <p role="status" className="text-sm text-red-800">
        {(job.errorCode && jobErrors[job.errorCode]) || "Could not generate a suggestion. Request a new suggestion to try again."}
      </p>}
      {job?.status === "applied" && <p role="status" className="text-sm">Approved metadata saved.</p>}
      {enabled && available && sourceReady && canEdit && !active && job?.status !== "ready" && (
        <button type="button" disabled={busy} className={button} onClick={() => update("POST")}>Request suggestion</button>
      )}
      {job?.draft && (
        <form onSubmit={approve}>
          <fieldset disabled={busy || !canEdit || !enabled} className="space-y-3">
            <label className="block text-sm">Suggested title<input className={field} name="title" defaultValue={job.draft.title} maxLength={metadataLimits.title} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="useTitle" /> Replace saved title</label>
            <label className="block text-sm">Summary<input className={field} name="summary" defaultValue={job.draft.summary} maxLength={metadataLimits.summary} required /></label>
            <label className="block text-sm">Add tags (comma-separated)<input className={field} name="tags" defaultValue={job.draft.tags.join(", ")} maxLength={metadataLimits.tags * (metadataLimits.tag + 2)} /></label>
            <button className={button} type="submit">Apply metadata</button>
          </fieldset>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    </section>
  );
}
