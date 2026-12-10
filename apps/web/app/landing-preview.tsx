"use client";

import { useState } from "react";

const categories = ["All items", "Notes", "Links", "Files"] as const;

const sampleItems = [
  {
    id: "lease", category: "Files", label: "PDF", color: "bg-emerald-100 text-emerald-900",
    title: "Apartment lease.pdf", detail: "Lease terms and move-in dates",
    excerpt: "The security deposit is due before move-in. Utilities are set up separately.",
  },
  {
    id: "packing", category: "Notes", label: "NOTE", color: "bg-amber-100 text-amber-900",
    title: "Weekend packing list", detail: "A note for the hiking trip",
    excerpt: "Pack a rain jacket, trail map, phone charger, and an extra pair of socks.",
  },
  {
    id: "plants", category: "Links", label: "LINK", color: "bg-sky-100 text-sky-900",
    title: "A guide to houseplants", detail: "Saved article",
    excerpt: "Check the soil before watering. Most houseplants grow well in indirect light.",
  },
  {
    id: "workshop", category: "Files", label: "IMG", color: "bg-violet-100 text-violet-900",
    title: "Workshop whiteboard.png", detail: "Screenshot with text extracted",
    excerpt: "Project milestones from the planning workshop. Review the draft before Friday.",
  },
];

export function LandingPreview() {
  const [category, setCategory] = useState<(typeof categories)[number]>("All items");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("lease");
  const term = query.trim().toLowerCase();
  const results = sampleItems.filter((item) =>
    (category === "All items" || item.category === category) &&
    `${item.title} ${item.detail} ${item.excerpt}`.toLowerCase().includes(term));
  const selected = results.find((item) => item.id === selectedId) ?? results[0];

  return (
    <section id="preview" aria-labelledby="preview-title"
      className="mx-auto mt-10 max-w-5xl scroll-mt-6 overflow-hidden rounded-[1.35rem] border border-white/25 bg-paper text-left text-ink shadow-[0_24px_80px_#0005] sm:mt-14 sm:rounded-3xl">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-white px-4 py-3.5 sm:px-6">
        <h2 id="preview-title" className="flex items-center gap-2.5 text-sm font-semibold">
          <span aria-hidden="true" className="grid size-7 place-items-center rounded-lg bg-accent text-white">↳</span>
          Sample workspace
        </h2>
        <p className="text-xs font-medium text-muted">Try searching for “lease” or “packing”.</p>
      </div>

      <div className="grid gap-3 p-3 sm:grid-cols-[8rem_minmax(0,1fr)] sm:p-4 lg:grid-cols-[9rem_minmax(0,1fr)_15.5rem]">
        <div role="group" aria-label="Sample item types" className="flex flex-wrap gap-1 self-start rounded-xl border border-line bg-white p-1.5 sm:grid sm:p-2">
          {categories.map((name) => (
            <button type="button" key={name} aria-pressed={category === name}
              onClick={() => setCategory(name)}
              className="rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-muted hover:bg-panel aria-pressed:bg-panel aria-pressed:text-ink sm:px-3 sm:text-sm">
              {name}
            </button>
          ))}
        </div>

        <div className="min-w-0 overflow-hidden rounded-xl border border-line bg-white">
          <div className="border-b border-line p-3">
            <label htmlFor="sample-search" className="sr-only">Search sample items</label>
            <input id="sample-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder="Search sample items" maxLength={120}
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-base placeholder:text-muted sm:text-sm" />
          </div>
          <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-1">
            <h3 className="text-sm font-semibold">Saved items</h3>
            <p role="status" className="text-xs text-muted">{results.length} {results.length === 1 ? "item" : "items"}</p>
          </div>
          {results.length ? (
            <ul className="space-y-1 p-2">
              {results.map((item) => (
                <li key={item.id}>
                  <button type="button" aria-pressed={selected?.id === item.id} aria-controls="sample-item-details"
                    onClick={() => setSelectedId(item.id)}
                    className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-paper aria-pressed:bg-panel">
                    <span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded-md text-[0.6rem] font-bold ${item.color}`}>{item.label}</span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold wrap-break-word">{item.title}</span>
                      <span className="mt-0.5 block text-xs text-muted">{item.detail}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3 py-6 text-sm text-muted">No sample items match. Try another search or item type.</p>
          )}
        </div>

        <div id="sample-item-details" className="rounded-xl border border-line bg-white p-4 sm:col-start-2 lg:col-start-auto">
          <h3 className="text-sm font-semibold">Item preview</h3>
          {selected ? (
            <div className="mt-3 rounded-lg bg-paper p-3">
              <span className={`inline-flex rounded-md px-2 py-1 text-[0.65rem] font-bold ${selected.color}`}>{selected.label}</span>
              <p className="mt-2.5 text-sm font-semibold wrap-break-word">{selected.title}</p>
              <p className="mt-2 text-xs leading-relaxed text-muted">{selected.excerpt}</p>
            </div>
          ) : <p className="mt-3 text-sm text-muted">Matching items appear here when selected.</p>}
        </div>
      </div>
    </section>
  );
}
