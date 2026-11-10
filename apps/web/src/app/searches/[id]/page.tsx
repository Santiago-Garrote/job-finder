import { parseSearchQuery } from "@jf/discovery";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { loadSearch } from "@/server/queries";
import { EMPTY_SEARCH, SearchForm, type SearchFormValue } from "../search-form";

export default function EditSearchPage({ params }: PageProps<"/searches/[id]">) {
  return (
    <>
      <PageHeader title="Edit search" />
      <Suspense fallback={<Loading />}>
        <Edit params={params} />
      </Suspense>
    </>
  );
}

async function Edit({ params }: { params: PageProps<"/searches/[id]">["params"] }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const s = await loadSearch(id);
  if (!s) notFound();

  const value: SearchFormValue = {
    ...EMPTY_SEARCH,
    id: s.id,
    name: s.name,
    source: s.source as SearchFormValue["source"],
    intervalHours: s.intervalHours,
    enabled: s.enabled,
    autoApply: s.autoApply,
    minScore: s.minScore,
  };
  try {
    const q = parseSearchQuery(s.source, s.query);
    value.source = q.source;
    value.filters = q.query.filters;
    if (q.source === "linkedin") {
      const { filters: _, ...li } = q.query;
      value.linkedin = li;
    } else {
      value.boards = q.query.boards;
    }
  } catch {
    // Stored query no longer valid: start the form from defaults for this source.
  }
  return <SearchForm initial={value} />;
}
