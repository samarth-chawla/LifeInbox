"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Status = { enabled: boolean; indexed: number; pending: number; failed: number };

export function SemanticSetting({ status }: { status: Status }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function toggle() {
    setBusy(true);
    setError(false);
    try {
      const response = await fetch("/api/v1/me/settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ semanticSearchEnabled: !status.enabled }),
      });
      if (!response.ok) throw new Error("Could not update semantic search");
      router.refresh();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-6 space-y-3 border-t border-line pt-5" aria-labelledby="semantic-title">
      <h2 id="semantic-title" className="text-xl font-semibold">Semantic search</h2>
      <p className="text-sm">Find items by meaning. The English model runs on the LifeInbox server. Turning this off removes your semantic index.</p>
      {status.enabled && <p className="text-sm">{status.indexed} indexed · {status.pending} pending · {status.failed} failed</p>}
      <div className="flex flex-wrap gap-4">
        <button type="button" disabled={busy} onClick={toggle} className="text-sm font-medium text-accent underline disabled:opacity-60">
          {busy ? "Saving…" : status.enabled ? "Turn off semantic search" : "Turn on semantic search"}
        </button>
        {status.enabled && <button type="button" onClick={() => router.refresh()} className="text-sm text-accent underline">Refresh status</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-800">Could not save the setting. Try again.</p>}
    </section>
  );
}
