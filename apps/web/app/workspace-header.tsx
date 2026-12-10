import Link from "next/link";
import { Brand } from "./brand";

const destinations = [
  ["/dashboard", "Dashboard"],
  ["/notes", "Notes"],
  ["/links", "Links"],
  ["/files", "Files"],
  ["/search", "Search"],
  ["/account", "Settings"],
] as const;

export function WorkspaceHeader({ current }: { current?: (typeof destinations)[number][0] }) {
  return (
    <header className="border-b border-line bg-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-10 gap-y-3 px-5 py-3.5 sm:px-8">
        <Brand href="/dashboard" />
        <nav aria-label="Workspace" className="flex flex-wrap items-center gap-1 text-sm font-semibold">
          {destinations.map(([href, label]) => (
            <Link key={href} href={href} aria-current={current === href ? "page" : undefined}
              className="rounded-lg px-3 py-2 text-muted hover:bg-panel hover:text-ink aria-[current=page]:bg-panel aria-[current=page]:text-accent">
              {label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
