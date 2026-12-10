import Link from "next/link";

export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="inline-flex shrink-0 items-center gap-2.5 rounded-sm text-lg font-semibold tracking-tight">
      <span aria-hidden="true" className="grid size-9 place-items-center rounded-xl bg-accent text-lg text-white">↳</span>
      LifeInbox
    </Link>
  );
}
