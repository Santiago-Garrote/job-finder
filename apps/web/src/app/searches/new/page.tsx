import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { EMPTY_SEARCH, SearchForm } from "../search-form";

export const metadata: Metadata = { title: "New search" };

export default function NewSearchPage() {
  return (
    <>
      <PageHeader title="New search" />
      <SearchForm initial={EMPTY_SEARCH} />
    </>
  );
}
