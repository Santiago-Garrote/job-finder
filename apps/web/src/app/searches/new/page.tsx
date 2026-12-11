import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { NewSearch } from "./new-search";

export const metadata: Metadata = { title: "New search" };

export default function NewSearchPage({ searchParams }: PageProps<"/searches/new">) {
  return (
    <>
      <PageHeader title="New search" />
      <Suspense>
        <WithHunt searchParams={searchParams} />
      </Suspense>
    </>
  );
}

/** From a hunt's Setup (?hunt=…): the search is created in that hunt. */
async function WithHunt({ searchParams }: { searchParams: PageProps<"/searches/new">["searchParams"] }) {
  const { hunt } = await searchParams;
  return <NewSearch huntId={typeof hunt === "string" ? hunt : undefined} />;
}
