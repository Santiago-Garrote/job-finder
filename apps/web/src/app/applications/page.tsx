import { firstHuntId } from "@jf/db";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { db } from "@/server/db";

/**
 * Applications used to be a page of its own; it's a tab of each hunt now. Old links go to
 * the hunts, or (with a tab, like ?tab=attention) to that part of the first hunt.
 */
export default function ApplicationsPage({ searchParams }: PageProps<"/applications">) {
  return (
    <Suspense>
      <Redirect searchParams={searchParams} />
    </Suspense>
  );
}

async function Redirect({ searchParams }: { searchParams: PageProps<"/applications">["searchParams"] }) {
  await connection();
  const [{ tab }, first] = await Promise.all([searchParams, firstHuntId(db)]);
  return redirect(first ? `/hunts/${first}${typeof tab === "string" ? `?tab=${encodeURIComponent(tab)}` : "?tab=send"}` : "/hunts");
}
