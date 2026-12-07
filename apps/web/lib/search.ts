import type { CaptureKind } from "@lifeinbox/types";
import { noteLimits, notesHref } from "./notes.ts";

export const searchKinds: Record<CaptureKind, string> = {
  note: "Note",
  url: "Saved link",
  pdf: "PDF",
  image: "Image",
  document: "Document",
};
export const searchLimits = { query: 120, page: 100, pageSize: 20 } as const;

export type SearchParams = {
  q: string | null;
  kind: CaptureKind | null;
  tag: string | null;
  from: string | null;
  to: string | null;
  page: number;
};

export type SearchItem = {
  id: string;
  kind: CaptureKind;
  title: string;
  createdAt: string;
  tags: string[];
  filename: string | null;
  originalUrl: string | null;
  snippet: string;
};

const fields = ["q", "kind", "tag", "from", "to", "page"];
const unsafeChars = /[\p{Cc}\p{Cs}]/u;

function isDate(value: string) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function parseSearchParams(input: URLSearchParams): SearchParams | null {
  if (input.size > fields.length || [...input.keys()].some((field) => !fields.includes(field) || input.getAll(field).length !== 1)) return null;
  const q = input.get("q")?.trim() || null;
  const kind = input.get("kind") || null;
  const tag = input.get("tag")?.trim() || null;
  const from = input.get("from") || null;
  const to = input.get("to") || null;
  const rawPage = input.get("page") ?? "1";
  const page = Number(rawPage);
  if (q && (q.length > searchLimits.query || unsafeChars.test(q) || !/[\p{L}\p{N}]/u.test(q))) return null;
  if (kind && !Object.hasOwn(searchKinds, kind)) return null;
  if (tag && (tag.length > noteLimits.tag || unsafeChars.test(tag) || tag.includes(","))) return null;
  if ((from && !isDate(from)) || (to && !isDate(to)) || (from && to && from > to)) return null;
  if (!/^[1-9]\d{0,2}$/.test(rawPage) || page > searchLimits.page) return null;
  return { q, kind: kind as CaptureKind | null, tag, from, to, page };
}

export function hasSearchFilters(params: SearchParams) {
  return Boolean(params.q || params.kind || params.tag || params.from || params.to);
}

export function searchHref(params: SearchParams, page: number, semantic = false) {
  const query = new URLSearchParams();
  for (const key of ["q", "kind", "tag", "from", "to"] as const) {
    if (params[key]) query.set(key, params[key]);
  }
  if (page > 1) query.set("page", String(page));
  if (semantic) query.set("mode", "semantic");
  return query.size ? `/search?${query}` : "/search";
}

export function searchItemHref(item: Pick<SearchItem, "id" | "kind">) {
  if (item.kind === "note") return notesHref(1, item.id);
  if (item.kind === "url") return `/links?${new URLSearchParams({ link: item.id })}`;
  return `/files?${new URLSearchParams({ file: item.id })}`;
}
