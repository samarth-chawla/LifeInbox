"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";

const forms = {
  signIn: { title: "Sign in", button: "Sign in", path: "/sign-in/email" },
  signUp: { title: "Create an account", button: "Create account", path: "/sign-up/email" },
  verify: { title: "Verify your email", button: "Verify code", path: "/email-otp/verify-email" },
  forgot: { title: "Reset your password", button: "Request reset link", path: "/request-password-reset" },
  reset: { title: "Choose a new password", button: "Save password", path: "/reset-password" },
} as const;

const verificationEmailKey = "lifeinbox.verification-email";

function readVerificationEmail() {
  try { return sessionStorage.getItem(verificationEmailKey) ?? ""; }
  catch { return ""; }
}

function saveVerificationEmail(email: string) {
  try {
    if (email) sessionStorage.setItem(verificationEmailKey, email);
    else sessionStorage.removeItem(verificationEmailKey);
  } catch {
    // The verification page also accepts an email address manually.
  }
}

function subscribeToVerificationEmail(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

export function AuthForm({ mode, token }: { mode: keyof typeof forms; token?: string }) {
  const router = useRouter();
  const savedEmail = useSyncExternalStore(subscribeToVerificationEmail, readVerificationEmail, () => "");
  const [enterEmail, setEnterEmail] = useState(false);
  const verificationEmail = mode === "verify" && !enterEmail ? savedEmail : "";
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const form = forms[mode];
  const hasPassword = mode === "signIn" || mode === "signUp" || mode === "reset";

  useEffect(() => {
    if (verificationEmail) codeInput.current?.focus();
  }, [verificationEmail]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    setFailed(false);
    const fields = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    const email = String(fields.get("email") ?? "").trim();
    const password = String(fields.get("password") ?? "");
    const otp = String(fields.get("otp") ?? "").trim();
    const resend = mode === "verify" && fields.get("action") === "resend";
    const verifyCode = mode === "verify" && !resend;
    if (verifyCode && !/^\d{6}$/.test(otp)) {
      setFailed(true);
      setMessage("Enter the six-digit code from your email.");
      codeInput.current?.focus();
      return;
    }
    const payload =
      mode === "signUp" ? { name: String(fields.get("name") ?? "").trim(), email, password, callbackURL: "/sign-in" } :
      mode === "signIn" ? { email, password } :
      mode === "forgot" ? { email, redirectTo: "/reset-password" } :
      resend ? { email, callbackURL: "/sign-in" } :
      verifyCode ? { email, otp } :
      { token, newPassword: password };

    setPending(true);
    try {
      const response = await fetch(`/api/auth${resend ? "/send-verification-email" : form.path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        setFailed(true);
        if (response.status === 429) setMessage("Too many attempts. Try again in a minute.");
        else if (response.status >= 500) setMessage("LifeInbox could not complete the request. Try again.");
        else if (verifyCode) setMessage("This code could not be verified. Check the email address and code, or request a new email.");
        else if (mode === "signIn") setMessage("Sign-in failed. Check your credentials and verify your email.");
        else setMessage("The request could not be completed. Check your details and try again.");
        return;
      }

      if (mode === "signUp") {
        const { next } = await response.json() as { next?: unknown };
        if (next !== "/verify-email" && next !== "/sign-in") throw new Error("Missing signup destination");
        saveVerificationEmail(next === "/verify-email" ? email : "");
        router.replace(next);
      } else if (mode === "signIn" || mode === "reset" || verifyCode) {
        if (mode === "signIn" || verifyCode) saveVerificationEmail("");
        router.replace(mode === "signIn" ? "/dashboard" : "/sign-in");
        router.refresh();
      } else {
        if (resend) setCode("");
        setMessage(mode === "forgot"
          ? "If the account can be reset, check your inbox for a reset link."
          : "Check your inbox for the latest verification code.");
      }
    } catch {
      setFailed(true);
      setMessage("LifeInbox could not be reached. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <h1 className="font-serif text-4xl tracking-tight">{form.title}</h1>
      {mode === "verify" && (
        <p id="verification-help" className="mt-3 text-sm leading-relaxed text-muted">
          Look for a six-digit code {verificationEmail
            ? <>in the inbox for <strong className="wrap-break-word text-ink">{verificationEmail}</strong>.</>
            : "in your LifeInbox verification email."} The code expires after five minutes.
        </p>
      )}
      <form key={mode} method="post" onSubmit={submit} className="mt-6 space-y-4">
        <fieldset disabled={pending} className="space-y-4">
          {mode === "signUp" && <Field name="name" label="Name" autoComplete="name" maxLength={100} />}
          {verificationEmail
            ? <input type="hidden" name="email" value={verificationEmail} />
            : mode !== "reset" && <Field name="email" label="Email" type="email" autoComplete="email" maxLength={254} />}
          {mode === "verify" && (
            <div>
              <label htmlFor="otp" className="text-sm font-medium">Verification code</label>
              <div className="group relative mt-2 rounded-xl focus-within:ring-2 focus-within:ring-accent focus-within:ring-offset-4">
                <input id="otp" name="otp" ref={codeInput} value={code}
                  autoComplete="one-time-code" inputMode="numeric" spellCheck={false}
                  aria-describedby="verification-help"
                  onChange={(event) => setCode(event.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
                  className="absolute inset-0 z-10 w-full cursor-text rounded-xl bg-transparent text-transparent caret-transparent outline-none" />
                <div aria-hidden="true" className="pointer-events-none grid grid-cols-6 gap-1.5 sm:gap-2">
                  {Array.from({ length: 6 }, (_, index) => (
                    <span key={index} data-next={index === code.length || undefined}
                      className={`grid h-12 place-items-center rounded-xl border font-mono text-xl font-semibold sm:h-14 ${code[index] ? "border-accent bg-panel text-ink" : "border-line bg-paper text-muted/60"} group-focus-within:data-next:border-accent group-focus-within:data-next:bg-white`}>
                      {code[index] ?? "–"}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
          {hasPassword && (
            <Field
              name="password"
              label={mode === "reset" ? "New password" : "Password"}
              type="password"
              autoComplete={mode === "signIn" ? "current-password" : "new-password"}
              minLength={mode === "signIn" ? undefined : 12}
              maxLength={128}
              aside={mode === "signIn" && (
                <Link href="/forgot-password" className="rounded-sm text-sm font-semibold text-accent hover:underline">Forgot password?</Link>
              )}
            />
          )}
          <button type="submit" className="w-full rounded-xl bg-accent px-4 py-3 font-semibold text-white hover:bg-ink disabled:opacity-60">
            {pending ? "Please wait…" : form.button}
          </button>
          {mode === "verify" && (
            <button type="submit" name="action" value="resend" className="mx-auto block rounded-lg px-3 py-2 text-sm font-semibold text-accent hover:bg-panel disabled:opacity-60">
              Send a new verification email
            </button>
          )}
        </fieldset>
        {message && (
          <p role={failed ? "alert" : "status"} className={`rounded-lg px-3 py-2.5 text-sm ${failed ? "bg-red-50 text-red-900" : "bg-panel text-ink"}`}>
            {message}
          </p>
        )}
      </form>
      {mode === "signIn" ? (
        <div className="mt-6 space-y-3 border-t border-line pt-5 text-center text-sm">
          <p className="text-muted">New to LifeInbox?</p>
          <Link href="/sign-up" className="block rounded-xl border border-line px-4 py-2.5 font-semibold text-ink hover:bg-panel">Create an account</Link>
          <Link href="/verify-email" className="inline-block rounded-sm px-2 py-1 text-sm font-medium text-muted hover:text-accent hover:underline">Need to verify your email?</Link>
        </div>
      ) : (
        <nav aria-label="Account help" className="mt-6 flex flex-wrap justify-center gap-x-5 gap-y-2 border-t border-line pt-5 text-sm font-semibold text-accent">
          <Link href="/sign-in" className="rounded-sm hover:underline">Back to sign in</Link>
          {verificationEmail && (
            <button type="button" disabled={pending} onClick={() => {
              saveVerificationEmail("");
              setEnterEmail(true);
              setCode("");
              setMessage("");
              setFailed(false);
            }} className="rounded-sm hover:underline disabled:opacity-60">Use a different email</button>
          )}
          {mode === "signUp" && <Link href="/verify-email" className="rounded-sm hover:underline">Enter a verification code</Link>}
        </nav>
      )}
    </>
  );
}

function Field({ label, aside, ...input }: { label: string; aside?: ReactNode } & React.ComponentPropsWithoutRef<"input">) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-baseline gap-x-3">
      <label htmlFor={input.name} className="col-start-1 row-start-1 text-sm font-medium">{label}</label>
      <input
        {...input}
        id={input.name}
        required
        className="col-span-2 row-start-2 mt-1.5 min-w-0 rounded-xl border border-line bg-paper px-3 py-2.5 text-base focus-visible:outline-2 focus-visible:outline-accent"
      />
      {aside && <div className="col-start-2 row-start-1">{aside}</div>}
    </div>
  );
}
