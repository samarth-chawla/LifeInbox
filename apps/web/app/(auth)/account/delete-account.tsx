"use client";

import { useState, type FormEvent } from "react";

const messages: Record<string, string> = {
  INVALID_PASSWORD: "Your password didn’t match. Try again.",
  INVALID_DELETION_REQUEST: "Enter your password and type DELETE to confirm.",
  DELETION_RATE_LIMIT: "Too many attempts. Try again in 15 minutes.",
  UNAUTHENTICATED: "Sign in again before requesting deletion.",
};

export function DeleteAccount() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const confirmation = form.get("confirmation");
    if (confirmation !== "DELETE") {
      setError(messages.INVALID_DELETION_REQUEST);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/v1/me", {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation, password: form.get("password") }),
      });
      if (response.status === 202) {
        window.location.replace("/account/deletion-requested");
        return;
      }
      const result = await response.json().catch(() => ({}));
      setError(messages[result.code] ?? "Couldn’t request account deletion. Try again.");
    } catch { setError("Couldn’t request account deletion. Try again."); }
    finally { setBusy(false); }
  }

  return (
    <section className="mt-6 space-y-3 border-t border-line pt-5" aria-labelledby="delete-account-title">
      <h2 id="delete-account-title" className="text-xl font-semibold">Delete account</h2>
      <p className="text-sm">Permanently delete your account, saved items, files, and exports. Download a copy of your data first if you want to keep it.</p>
      <details>
        <summary className="cursor-pointer text-sm font-medium text-red-800 underline">Request account deletion</summary>
        <form onSubmit={submit} className="mt-3">
          <fieldset disabled={busy} className="space-y-3">
            <label className="grid gap-1 text-sm">Current password
              <input name="password" type="password" autoComplete="current-password" required maxLength={1024}
                className="rounded-lg border border-line px-3 py-2" />
            </label>
            <label className="grid gap-1 text-sm">Type DELETE to confirm
              <input name="confirmation" autoComplete="off" required maxLength={6} className="rounded-lg border border-line px-3 py-2" />
            </label>
            <button type="submit" className="rounded-lg bg-red-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
              {busy ? "Requesting deletion…" : "Permanently delete account"}
            </button>
          </fieldset>
          {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
        </form>
      </details>
    </section>
  );
}
