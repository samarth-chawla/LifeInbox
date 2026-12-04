import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { isNoteId, parseNotesPage } from "../../lib/notes";
import { getUploadLimitBytes } from "../../server/env";
import { requireOwner } from "../../server/require-owner";
import { getAccount } from "../../server/services/account";
import { getFile, getFiles } from "../../server/services/uploads";
import { FileWorkspace } from "./file-workspace";

export default async function FilesPage({ searchParams }: { searchParams: Promise<{ page?: string; file?: string }> }) {
  const owner = await requireOwner(await headers()).catch(() => null);
  if (owner?.status === 401) redirect("/sign-in");
  const query = await searchParams;
  const page = (typeof query.page === "string" && parseNotesPage(query.page)) || 1;
  const fileId = typeof query.file === "string" && isNoteId(query.file) ? query.file : null;
  if (query.file !== undefined && !fileId) notFound();
  const [account, files] = owner?.status === 200
    ? await Promise.all([
      getAccount(owner.ownerId),
      fileId ? getFile(owner.ownerId, fileId).then((item) => item && { items: [item], page: 1, hasMore: false }) : getFiles(owner.ownerId, page),
    ]).catch(() => [])
    : [];
  if (account && fileId && !files) notFound();

  return (
    <main className="min-h-dvh bg-panel/70">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Link href="/" className="font-semibold">LifeInbox</Link>
          <nav aria-label="Workspace" className="flex flex-wrap gap-5 text-sm font-medium text-accent">
            <Link href="/notes" className="hover:underline">Notes</Link>
            <Link href="/links" className="hover:underline">Saved links</Link>
            <Link href="/search" className="hover:underline">Search</Link>
            <Link href="/account" className="hover:underline">Account</Link>
          </nav>
        </div>
      </header>
      <div className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-11">
        <h1 className="mb-6 font-serif text-5xl tracking-tight sm:text-6xl">Files</h1>
        {fileId && <Link href="/files" className="mb-4 inline-block text-sm text-accent underline">All files</Link>}
        {account && files ? (
          <FileWorkspace key={fileId ?? page} files={files} selected={Boolean(fileId)}
            canUpload={account.trial.status === "active"} maxBytes={getUploadLimitBytes()} />
        ) : <p role="alert">Your files are currently unavailable.</p>}
      </div>
    </main>
  );
}
