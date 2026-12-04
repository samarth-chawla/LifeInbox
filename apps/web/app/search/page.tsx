import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { noteLimits } from "../../lib/notes";
import { hasSearchFilters, parseSearchParams, searchHref, searchItemHref, searchKinds, searchLimits } from "../../lib/search";
import { parsePublicWebUrl } from "../../server/links/url";
import { requireOwner } from "../../server/require-owner";
import { searchForOwner } from "../../server/services/search";

const field = "rounded-lg border border-line bg-white/70 px-3 py-2.5";
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const owner = await requireOwner(await headers()).catch(() => null);
  if (owner?.status === 401) redirect("/sign-in");

  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const part of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, part);
  }
  const params = parseSearchParams(query);
  const submitted = params && hasSearchFilters(params);
  const results = owner?.status === 200 && submitted ? await searchForOwner(owner.ownerId, params).catch(() => null) : null;

  return (
    <main className="min-h-dvh bg-panel/70">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Link href="/" className="font-semibold">LifeInbox</Link>
          <nav aria-label="Workspace" className="flex flex-wrap gap-5 text-sm font-medium text-accent">
            <Link href="/notes" className="hover:underline">Notes</Link>
            <Link href="/links" className="hover:underline">Saved links</Link>
            <Link href="/files" className="hover:underline">Files</Link>
            <Link href="/account" className="hover:underline">Account</Link>
          </nav>
        </div>
      </header>
      <div className="mx-auto max-w-4xl px-5 py-8 sm:px-8 sm:py-11">
        <h1 className="mb-6 font-serif text-5xl tracking-tight sm:text-6xl">Search</h1>
        {owner?.status === 200 ? (
          <>
            <form action="/search" method="get" className="grid gap-4 rounded-2xl border border-line bg-paper p-5 sm:p-7">
              <label className="grid gap-2 text-sm font-medium">Keywords
                <input type="search" name="q" defaultValue={params?.q ?? ""} maxLength={searchLimits.query} className={field} />
              </label>
              <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-4">
                <label className="grid gap-2 text-sm font-medium">Type
                  <select name="kind" defaultValue={params?.kind ?? ""} className={field}>
                    <option value="">Any type</option>
                    {Object.entries(searchKinds).map(([kind, name]) => <option key={kind} value={kind}>{name}</option>)}
                  </select>
                </label>
                <label className="grid gap-2 text-sm font-medium">Exact tag
                  <input name="tag" defaultValue={params?.tag ?? ""} maxLength={noteLimits.tag} className={field} />
                </label>
                <label className="grid gap-2 text-sm font-medium">Saved from (UTC)
                  <input type="date" name="from" defaultValue={params?.from ?? ""} className={field} />
                </label>
                <label className="grid gap-2 text-sm font-medium">Saved through (UTC)
                  <input type="date" name="to" defaultValue={params?.to ?? ""} className={field} />
                </label>
              </div>
              <div className="flex items-center gap-4">
                <button type="submit" className="rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-ink">Search</button>
                {query.size > 0 && <Link href="/search" className="text-sm text-accent underline">Clear</Link>}
              </div>
            </form>
            {!params && <p role="alert" className="mt-5 text-sm text-red-800">Check your search terms, date range, or filters.</p>}
            {submitted && !results && <p role="alert" className="mt-5 text-sm text-red-800">Search is temporarily unavailable. Try again shortly.</p>}
            {params && results && (
              <section className="mt-6 rounded-2xl border border-line bg-paper p-5 sm:p-7" aria-labelledby="results-title">
                <h2 id="results-title" className="font-serif text-3xl">Results</h2>
                {results.items.length ? (
                  <ul className="mt-3 divide-y divide-line">
                    {results.items.map((item) => {
                      const original = item.originalUrl && parsePublicWebUrl(item.originalUrl);
                      return (
                        <li key={item.id} className="grid gap-1 py-4">
                          <Link className="wrap-break-word font-semibold text-accent underline" href={searchItemHref(item)}>{item.title}</Link>
                          <p className="wrap-break-word text-sm text-muted">{searchKinds[item.kind]} · {date.format(new Date(item.createdAt))}{item.filename && ` · ${item.filename}`}</p>
                          {!!item.tags.length && <p className="wrap-break-word text-sm text-muted">{item.tags.join(", ")}</p>}
                          <p className="wrap-break-word text-sm">{item.snippet}</p>
                          {original && <a className="w-fit text-sm text-accent underline" href={original.href} target="_blank" rel="noreferrer">Open original link</a>}
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="mt-3 text-sm text-muted">No items matched your search.</p>}
                {(results.page > 1 || results.hasMore) && (
                  <nav aria-label="Result pages" className="mt-4 flex gap-4 text-sm text-accent underline">
                    {results.page > 1 && <Link href={searchHref(params, results.page - 1)}>Previous</Link>}
                    {results.hasMore && <Link href={searchHref(params, results.page + 1)}>Next</Link>}
                  </nav>
                )}
              </section>
            )}
          </>
        ) : <p role="alert" className="text-sm text-red-800">Your account is currently unavailable.</p>}
      </div>
    </main>
  );
}
