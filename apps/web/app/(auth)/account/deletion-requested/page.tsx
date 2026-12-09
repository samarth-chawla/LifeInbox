import Link from "next/link";

export default function DeletionRequestedPage() {
  return (
    <>
      <h1 className="font-serif text-4xl tracking-tight">Account deletion requested</h1>
      <p className="mt-4">LifeInbox signed you out and blocked account access. Cleanup runs in the background.</p>
      <Link href="/" className="mt-6 inline-block font-medium text-accent underline">Back to LifeInbox</Link>
    </>
  );
}
