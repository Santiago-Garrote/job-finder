import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { NewSearch } from "./new-search";

export const metadata: Metadata = { title: "New search" };

export default function NewSearchPage() {
  return (
    <>
      <PageHeader title="New search" />
      <NewSearch />
    </>
  );
}
