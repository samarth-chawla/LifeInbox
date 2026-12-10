import { WorkspaceHeader } from "../workspace-header";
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
      <WorkspaceHeader current="/files" />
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
