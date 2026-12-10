"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { SettingSwitch } from "./setting-switch";

type Status = { enabled: boolean; indexed: number; pending: number; failed: number };

export function SemanticSetting({ status }: { status: Status }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [refreshing, startTransition] = useTransition();

  async function toggle() {
    setBusy(true);
    setError(false);
    try {
      const response = await fetch("/api/v1/me/settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ semanticSearchEnabled: !status.enabled }),
      });
      if (!response.ok) throw new Error("Could not update semantic search");
      startTransition(() => router.refresh());
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-6 space-y-3 border-t border-line pt-5" aria-labelledby="semantic-title">
      <div className="flex items-center justify-between gap-3">
        <h3 id="semantic-title" className="font-semibold">Semantic search</h3>
        <SettingSwitch labelId="semantic-title" enabled={status.enabled} disabled={busy || refreshing} onChange={toggle} />
      </div>
      <p className="text-sm">Find items by meaning. The English model runs on the LifeInbox server. Turning this off removes your semantic index.</p>
      {(busy || refreshing) && <p role="status" className="text-sm text-muted">Saving…</p>}
      {status.enabled && <p className="text-sm">{status.indexed} indexed · {status.pending} pending · {status.failed} failed</p>}
      {status.enabled && <button type="button" disabled={busy || refreshing} onClick={() => startTransition(() => router.refresh())}
        className="text-sm text-accent underline disabled:opacity-60">Refresh status</button>}
      {error && <p role="alert" className="text-sm text-red-800">Could not save the setting. Try again.</p>}
    </section>
  );
}
