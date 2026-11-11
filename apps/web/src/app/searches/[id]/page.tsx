import { parseSearchQuery } from "@jf/discovery";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { loadSearch } from "@/server/queries";
import { SearchForm } from "../search-form";
import { EMPTY_SEARCH, formValueFromQuery, type SearchFormValue } from "../search-value";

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

  let value: SearchFormValue = {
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
    value = formValueFromQuery(parseSearchQuery(s.source, s.query), value);
  } catch {
    // Stored query no longer valid: start the form from defaults for this source.
  }
  return <SearchForm initial={value} />;
}
