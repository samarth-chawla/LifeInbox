"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { MetadataProvider } from "../../../lib/ai-metadata";

const disclosures = {
  groq: {
    name: "Groq", url: "https://console.groq.com/docs/your-data",
    retention: "Groq may temporarily retain request content for reliability or abuse monitoring for up to 30 days unless longer retention is legally required.",
  },
  openai: {
    name: "OpenAI", url: "https://developers.openai.com/api/docs/guides/your-data",
    retention: "OpenAI does not train on API data by default and may retain content for abuse monitoring for up to 30 days, subject to its published exceptions.",
  },
};

export function AiMetadataSetting({ enabled, provider, consentProvider }: {
  enabled: boolean; provider: MetadataProvider | null; consentProvider: MetadataProvider | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const disclosure = provider ? disclosures[provider] : null;

  async function toggle(enable: boolean) {
    setBusy(true);
    setError(false);
    try {
      const response = await fetch("/api/v1/me/settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(enable ? { externalAiEnabled: true, aiMetadataProvider: provider } : { externalAiEnabled: false }),
      });
      if (!response.ok) throw new Error("Could not update the setting");
      router.refresh();
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  return (
    <section className="mt-6 space-y-3 border-t border-line pt-5" aria-labelledby="ai-metadata-title">
      <h2 id="ai-metadata-title" className="text-xl font-semibold">AI metadata suggestions</h2>
      {disclosure && <>
        <p className="text-sm">When you request a suggestion, LifeInbox sends the item title and up to 6,000 characters of its saved text to {disclosure.name}. {disclosure.retention}</p>
        <a href={disclosure.url} target="_blank" rel="noreferrer" className="block text-sm text-accent underline">{disclosure.name} data controls</a>
      </>}
      <p className="text-sm">Turning this off cancels pending jobs and removes unapproved drafts. Metadata you approved stays on your items.</p>
      {!disclosure && <p className="text-sm text-muted">AI suggestions are currently unavailable on this server.</p>}
      {consentProvider && !enabled && disclosure && <p className="text-sm">Approve {disclosure.name} to resume AI suggestions.</p>}
      {!enabled && disclosure && <button type="button" disabled={busy} onClick={() => toggle(true)} className="block text-sm font-medium text-accent underline disabled:opacity-60">
        Turn on AI suggestions
      </button>}
      {consentProvider && <button type="button" disabled={busy} onClick={() => toggle(false)} className="block text-sm font-medium text-accent underline disabled:opacity-60">
        Turn off AI suggestions
      </button>}
      {error && <p role="alert" className="text-sm text-red-800">Could not save the setting. Try again.</p>}
    </section>
  );
}
