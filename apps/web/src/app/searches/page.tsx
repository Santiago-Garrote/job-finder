import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { SearchChat } from "./search-chat";
import { SearchList } from "./search-list";

export const metadata: Metadata = { title: "Searches" };


export default function SearchesPage() {
  return (
    <>
      <PageHeader
        title="Searches"
        description="Saved searches the worker runs on a schedule. New postings that pass your filters land in Jobs, with their requirements read and scored against your profile."
        actions={
          <Link href="/searches/new" className={buttonVariants()}>
            <Plus /> New search
          </Link>
        }
      />
      <div className="grid gap-6">
        <SearchChat />
        <Suspense fallback={<Loading />}>
          <SearchList />
        </Suspense>
      </div>
    </>
  );
}
