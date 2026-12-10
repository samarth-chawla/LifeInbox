import Link from "next/link";
import { Brand } from "./brand";

const steps = [
  { title: "Save it", text: "Write a quick note, paste a link, or upload a screenshot, PDF, or text file." },
  { title: "Let it process", text: "LifeInbox extracts text from supported pages and files. You can see when the text is ready and open the original meanwhile." },
  { title: "Find it again", text: "Search by a word you remember or filter by type, tag, or date. Turn on semantic search to look for related ideas." },
];

const exampleItems = [
  ["PDF", "Apartment lease.pdf", "Text indexed", "bg-[#e6e8ff] text-[#393c7c]"],
  ["NOTE", "Weekend packing list", "Note", "bg-[#f4e7ce] text-[#76521c]"],
  ["LINK", "A guide to houseplants", "Saved link", "bg-[#dcf1e6] text-[#285542]"],
];

export default function HomePage() {
  return (
    <>
      <header className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-10">
        <Brand />
        <nav aria-label="Product" className="order-last flex w-full flex-wrap items-center gap-5 text-sm font-medium text-muted sm:order-0 sm:w-auto">
          <a className="hover:underline" href="#how-it-works">How it works</a>
          <a className="hover:underline" href="#privacy">Privacy</a>
        </nav>
        <Link href="/sign-in" className="rounded-lg border border-line bg-white px-4 py-2.5 text-sm font-semibold hover:bg-panel">Sign in</Link>
      </header>

      <main>
        <section className="mx-auto grid max-w-7xl items-center gap-10 px-5 pt-10 pb-16 sm:px-10 lg:grid-cols-[1fr_1fr] lg:gap-16 lg:pt-20 lg:pb-24">
          <div>
            <h1 className="font-serif text-[clamp(3.35rem,7vw,6.1rem)] leading-[0.95] tracking-tight">
              Save anything.<span className="block text-accent">Find it later.</span>
            </h1>
            <p className="mt-6 max-w-md text-lg leading-relaxed text-muted">
              Keep notes, links, screenshots, and documents in one private place. Find them again using the words you remember.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Link href="/sign-up" className="rounded-xl bg-accent px-6 py-3.5 font-semibold text-white hover:bg-ink">Create an account</Link>
              <a href="#how-it-works" className="rounded-lg px-3 py-3 text-sm font-semibold text-accent hover:underline">See how it works <span aria-hidden="true">↓</span></a>
            </div>
          </div>
          <figure className="rounded-[2rem] border border-line bg-[#e4eee7] bg-[radial-gradient(#b8ccbf_1px,transparent_1px)] bg-size-[18px_18px] p-5 sm:p-9">
            <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-xl shadow-emerald-950/10">
              <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-4 sm:px-6">
                <p className="text-sm font-semibold">Recently saved</p>
                <span className="rounded-md bg-panel px-2.5 py-1 text-xs font-semibold text-accent">Sample workspace</span>
              </div>
              <ol className="divide-y divide-line px-4 sm:px-6">
                {exampleItems.map(([kind, title, detail, color]) => (
                  <li key={title} className="flex items-center gap-3 py-4 sm:gap-4">
                    <span className={`grid size-11 shrink-0 place-items-center rounded-lg text-[0.65rem] font-bold ${color}`}>{kind}</span>
                    <div>
                      <p className="text-sm font-semibold sm:text-base">{title}</p>
                      <p className="mt-0.5 text-xs text-muted">{detail}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </figure>
        </section>

        <section id="how-it-works" className="scroll-mt-5 border-y border-line bg-white">
          <div className="mx-auto max-w-7xl px-5 py-14 sm:px-10 lg:py-20">
            <h2 className="font-serif text-4xl tracking-tight sm:text-5xl">How LifeInbox works</h2>
            <div className="mt-8 grid gap-4 md:grid-cols-3">
              {steps.map(({ title, text }, index) => (
                <div key={title} className="rounded-2xl border border-line bg-paper p-6">
                  <span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-panel text-sm font-bold text-accent">{index + 1}</span>
                  <h3 className="mt-4 text-xl font-semibold">{title}</h3>
                  <p className="mt-2 leading-relaxed text-muted">{text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="privacy" className="mx-auto grid max-w-7xl scroll-mt-5 gap-7 px-5 py-14 sm:px-10 md:grid-cols-2 lg:py-20">
          <div className="rounded-3xl bg-ink p-7 text-white sm:p-9">
            <h2 className="font-serif text-4xl tracking-tight">Your private archive</h2>
            <p className="mt-4 max-w-lg leading-relaxed text-emerald-50/85">Only your account can access your saved items. AI suggestions are opt-in. Use Settings to export your data or delete your account.</p>
          </div>
          <div id="trial" className="scroll-mt-5 rounded-3xl border border-line bg-panel p-7 sm:p-9">
            <h2 className="font-serif text-4xl tracking-tight">Start with a free trial</h2>
            <p className="mt-4 max-w-lg leading-relaxed text-muted">Capture and upload for up to seven days or until you reach your upload allowance. You can still find, download, and export items you saved after the trial ends.</p>
            <Link href="/sign-up" className="mt-5 inline-flex rounded-lg font-semibold text-accent underline underline-offset-4">Create an account</Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-line bg-white">
        <div className="mx-auto grid max-w-7xl gap-8 px-5 py-10 sm:px-10 md:grid-cols-[1.5fr_1fr_1fr]">
          <div>
            <Brand />
            <p className="mt-3 max-w-xs text-sm leading-relaxed text-muted">A searchable home for the information you want to keep.</p>
          </div>
          <nav aria-label="Product information" className="grid content-start justify-items-start gap-2.5 text-sm">
            <h2 className="mb-1 font-semibold">Product</h2>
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
