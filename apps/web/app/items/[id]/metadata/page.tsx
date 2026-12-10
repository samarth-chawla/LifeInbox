import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { isNoteId } from "../../../../lib/notes";
import { searchItemHref } from "../../../../lib/search";
import { requireOwner } from "../../../../server/require-owner";
import { getMetadataReview } from "../../../../server/services/ai-metadata";
import { WorkspaceHeader } from "../../../workspace-header";
import { MetadataEditor } from "./metadata-editor";

export default async function MetadataPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isNoteId(id)) notFound();
  const owner = await requireOwner(await headers());
  if (owner.status === 401) redirect("/sign-in");
  if (owner.status !== 200) notFound();
  const review = await getMetadataReview(owner.ownerId, id);
  if (!review) notFound();

  return (
    <>
      <WorkspaceHeader />
      <main className="px-5 py-8">
        <div className="mx-auto max-w-3xl space-y-5 rounded-2xl border border-line bg-white p-5 sm:p-7">
          <Link href={searchItemHref(review.item)} className="text-sm text-accent underline">Back to saved item</Link>
          <h1 className="wrap-break-word font-serif text-3xl">{review.item.title}</h1>
          {review.item.summary && <p className="wrap-break-word">{review.item.summary}</p>}
          {!!review.item.tags.length && <p className="wrap-break-word text-sm text-muted">{review.item.tags.join(", ")}</p>}
          <MetadataEditor key={review.job?.requestId ?? id} review={review} />
        </div>
      </main>
    </>
  );
}
