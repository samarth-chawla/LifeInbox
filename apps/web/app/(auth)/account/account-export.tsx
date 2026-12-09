"use client";

import { useEffect, useState } from "react";
import type { AccountExport } from "../../../lib/exports";

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const statuses = {
  queued: "Export queued.",
  running: "Preparing your export…",
  ready: "Your export is ready.",
  failed: "Could not prepare your export. You can request another one.",
  expired: "Your export has expired.",
};

export function AccountExportSection({ initial }: { initial: AccountExport | null | undefined }) {
  const [current, setCurrent] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = current?.id;
  const status = current?.status;
  const pending = status === "queued" || status === "running";

  useEffect(() => {
    if (!id || (!pending && status !== "ready")) return;
    const stop = new AbortController();
    const timer = window.setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch(`/api/v1/exports/${id}`, { signal: stop.signal });
        if (response.ok) setCurrent((await response.json()).export);
      } catch { /* Retry on the next poll. */ }
    }, pending ? 3000 : 15000);
    return () => { stop.abort(); window.clearInterval(timer); };
  }, [id, pending, status]);

  async function requestExport() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/v1/exports", { method: "POST" });
      if (response.status === 429) {
        setError("You’ve reached the export request limit. Try again later.");
        return;
      }
      if (!response.ok) throw new Error("Export request failed");
      setCurrent((await response.json()).export);
    } catch { setError("Could not request an export. Try again."); }
    finally { setBusy(false); }
  }

  return (
    <section className="mt-6 space-y-3 border-t border-line pt-5" aria-labelledby="account-export-title">
      <h2 id="account-export-title" className="text-xl font-semibold">Export your data</h2>
      {current === undefined ? <p className="text-sm">Exports are currently unavailable.</p> : (
        <>
          <p className="text-sm">Download a ZIP of your saved items, original files, tags, and settings. It’s available for 24 hours once ready.</p>
          {current && <p role="status" className="text-sm">{statuses[current.status]}</p>}
          {current?.status === "ready" && current.expiresAt && (
            <div className="space-y-2 text-sm">
              <a href={`/api/v1/exports/${current.id}/download`} className="font-medium text-accent underline">Download export ZIP</a>
              <p>Available until <time dateTime={current.expiresAt}>{date.format(new Date(current.expiresAt))} UTC</time>.</p>
            </div>
          )}
          {!pending && status !== "ready" && (
            <button type="button" onClick={requestExport} disabled={busy}
              className="text-sm font-medium text-accent underline disabled:opacity-60">{busy ? "Requesting…" : "Export my data"}</button>
          )}
          {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        </>
      )}
    </section>
  );
}
