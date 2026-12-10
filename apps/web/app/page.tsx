import Link from "next/link";
import { Brand } from "./brand";
import { LandingPreview } from "./landing-preview";

const steps = [
  { title: "Save it", text: "Write a quick note, paste a link, or upload a screenshot, PDF, or text file." },
  { title: "Let it process", text: "LifeInbox extracts text from supported pages and files. You can see when the text is ready and open the original meanwhile." },
  { title: "Find it again", text: "Search by a word you remember or filter by type, tag, or date. Turn on semantic search to look for related ideas." },
];

export default function HomePage() {
  return (
    <>
      <header className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-8 sm:py-5">
        <Brand />
        <nav aria-label="Product" className="order-last flex w-full flex-wrap items-center gap-5 text-sm font-medium text-muted sm:order-0 sm:w-auto">
          <a className="hover:underline" href="#preview">Preview</a>
          <a className="hover:underline" href="#how-it-works">How it works</a>
          <a className="hover:underline" href="#privacy">Privacy</a>
        </nav>
        <Link href="/sign-in" className="rounded-lg border border-line bg-white px-4 py-2.5 text-sm font-semibold hover:bg-panel">Sign in</Link>
      </header>

      <main>
        <section className="mx-auto max-w-7xl px-3.5 sm:px-8">
          <div className="rounded-[1.75rem] bg-[#122c26] bg-[radial-gradient(ellipse_at_50%_100%,#497b63_0%,transparent_65%)] px-3.5 pt-11 pb-5 text-center text-white sm:rounded-[2.25rem] sm:px-10 sm:pt-16 sm:pb-10 lg:px-14">
            <h1 className="mx-auto max-w-4xl font-sans text-[clamp(2.7rem,6vw,5.25rem)] leading-[0.99] font-semibold tracking-[-0.063em]">
              Save anything. <span className="block text-[#d4efb0]">Find it later.</span>
            </h1>
            <p className="mx-auto mt-4 max-w-xl px-1 text-base leading-relaxed text-[#e2eee5] sm:mt-5 sm:text-lg">
              A private inbox for your notes, links, screenshots, and files. Find what you need using the words you remember.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5 sm:mt-7 sm:gap-4">
              <Link href="/sign-up" className="rounded-xl bg-[#d4efb0] px-5 py-3 text-sm font-semibold text-ink hover:bg-white sm:px-6">
                Create an account
              </Link>
              <a href="#preview" className="rounded-xl border border-white/40 px-4 py-3 text-sm font-semibold text-white hover:bg-white/10">
                Try the preview <span aria-hidden="true">↓</span>
              </a>
            </div>
            <LandingPreview />
          </div>
        </section>

        <section id="how-it-works" className="mx-auto max-w-7xl scroll-mt-5 px-5 pt-14 sm:px-8 lg:pt-20">
          <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">How LifeInbox works</h2>
          <ol className="mt-6 grid gap-4 md:grid-cols-3">
            {steps.map(({ title, text }, index) => (
              <li key={title} className="rounded-2xl border border-line bg-white p-6">
                <span aria-hidden="true" className="grid size-8 place-items-center rounded-lg bg-panel text-sm font-semibold text-accent">{index + 1}</span>
                <h3 className="mt-4 text-xl font-semibold">{title}</h3>
                <p className="mt-2 leading-relaxed text-muted">{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="privacy" className="mx-auto grid max-w-7xl scroll-mt-5 gap-4 px-5 py-14 sm:px-8 md:grid-cols-2 lg:py-20">
          <div className="rounded-2xl border border-line bg-panel p-6 sm:p-8">
            <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Your private archive</h2>
            <p className="mt-3 max-w-lg leading-relaxed text-muted">Saved items are private to your account. AI suggestions are opt-in. Use Settings to export your data or delete your account.</p>
          </div>
          <div id="trial" className="scroll-mt-5 rounded-2xl border border-line bg-white p-6 sm:p-8">
            <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Start with a free trial</h2>
            <p className="mt-3 max-w-lg leading-relaxed text-muted">Capture and upload for up to seven days or until you reach your upload allowance. You can still find, download, and export saved items after the trial ends.</p>
            <Link href="/sign-up" className="mt-5 inline-flex rounded-lg font-semibold text-accent underline underline-offset-4">Create an account</Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-line bg-white">
        <div className="mx-auto grid max-w-7xl gap-8 px-5 py-10 sm:px-8 md:grid-cols-[1.5fr_1fr_1fr]">
          <div>
            <Brand />
            <p className="mt-3 max-w-xs text-sm leading-relaxed text-muted">A searchable home for the information you want to keep.</p>
          </div>
          <nav aria-label="Product information" className="grid content-start justify-items-start gap-2.5 text-sm">
            <h2 className="mb-1 font-semibold">Product</h2>
            <a href="#preview" className="text-muted hover:underline">Workspace preview</a>
            <a href="#how-it-works" className="text-muted hover:underline">How it works</a>
            <a href="#privacy" className="text-muted hover:underline">Privacy and data</a>
            <a href="#trial" className="text-muted hover:underline">Free trial</a>
          </nav>
          <nav aria-label="Account access" className="grid content-start justify-items-start gap-2.5 text-sm">
            <h2 className="mb-1 font-semibold">Account</h2>
            <Link href="/sign-up" className="text-muted hover:underline">Create an account</Link>
            <Link href="/sign-in" className="text-muted hover:underline">Sign in</Link>
            <Link href="/forgot-password" className="text-muted hover:underline">Reset your password</Link>
          </nav>
        </div>
      </footer>
    </>
  );
}
