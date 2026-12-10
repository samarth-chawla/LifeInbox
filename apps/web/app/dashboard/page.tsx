import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { searchItemHref, searchKinds, searchLimits } from "../../lib/search";
import { listItems } from "../../server/db/items";
import { getPool } from "../../server/db/pool";
import { requireOwner } from "../../server/require-owner";
import { getAccount } from "../../server/services/account";
import { WorkspaceHeader } from "../workspace-header";

const captureActions = [
  { href: "/notes", title: "Write a note", description: "Save a thought, a checklist, or something to remember." },
  { href: "/links", title: "Save a link", description: "Keep an article or website you want to revisit." },
  { href: "/files", title: "Upload a file", description: "Add a PDF, screenshot, image, or text document." },
];

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

export default async function DashboardPage() {
  const owner = await requireOwner(await headers()).catch(() => null);
  if (owner?.status === 401) redirect("/sign-in");
  const workspace = owner?.status === 200
    ? await Promise.all([getAccount(owner.ownerId), listItems(getPool(), owner.ownerId, 6)]).catch(() => null)
    : null;
  const [account, items] = workspace ?? [];

  return (
    <>
      <WorkspaceHeader current="/dashboard" />
      <main className="mx-auto max-w-7xl px-5 py-9 sm:px-8 sm:py-12">
        <h1 className="font-serif text-5xl tracking-tight sm:text-6xl">Your inbox</h1>
        {account && items ? (
          <>
            <p className="mt-3 text-muted">Save something for later or find something you already kept.</p>
            <form action="/search" method="get" className="mt-7 flex max-w-2xl flex-wrap gap-2 rounded-2xl border border-line bg-white p-2">
              <label htmlFor="inbox-search" className="sr-only">Search saved items</label>
              <input id="inbox-search" type="search" name="q" placeholder="Search your saved items" maxLength={searchLimits.query}
                required className="min-w-0 flex-1 rounded-lg px-3 py-2.5 placeholder:text-muted focus-visible:outline-2 focus-visible:outline-accent" />
              <button type="submit" className="rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-ink">Search</button>
            </form>

            {account.trial.status === "active" ? (
              <section className="mt-10" aria-labelledby="add-heading">
                <h2 id="add-heading" className="text-xl font-semibold">Add to your inbox</h2>
                <div className="mt-4 grid gap-3 md:grid-cols-3">
                  {captureActions.map(({ href, title, description }) => (
                    <Link key={href} href={href} className="group rounded-2xl border border-line bg-white p-5 hover:border-accent hover:bg-panel">
                      <p className="flex items-center justify-between gap-3 text-lg font-semibold text-accent">
                        {title}<span aria-hidden="true">→</span>
                      </p>
                      <p className="mt-2 text-sm leading-relaxed text-muted">{description}</p>
                    </Link>
                  ))}
                </div>
              </section>
            ) : (
              <p className="mt-8 rounded-xl border border-line bg-panel p-4 text-sm">
                Your trial has ended. You can still open and search saved items.
                <Link href="/account" className="ml-2 font-semibold text-accent underline">View trial details</Link>
              </p>
            )}

            <section className="mt-10 overflow-hidden rounded-2xl border border-line bg-white" aria-labelledby="recent-heading">
              <h2 id="recent-heading" className="border-b border-line px-5 py-4 text-xl font-semibold">Recently saved</h2>
              {items.length ? (
                <ul className="divide-y divide-line">
                  {items.map((item) => (
                    <li key={item.id}>
                      <Link href={searchItemHref(item)} prefetch={false} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-4 hover:bg-panel">
                        <span className="min-w-0 wrap-break-word font-semibold">{item.title}</span>
                        <span className="text-sm text-muted">{searchKinds[item.kind]} · {date.format(item.createdAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="px-5 py-6 text-sm text-muted">Items you save will appear here.</p>}
            </section>
          </>
        ) : <p role="alert" className="mt-4 text-muted">Your inbox is currently unavailable. Try refreshing the page.</p>}
      </main>
    </>
  );
}
