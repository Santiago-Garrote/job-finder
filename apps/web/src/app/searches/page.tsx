import { parseSearchQuery } from "@jf/discovery";
import { Pencil, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ago } from "@/lib/format";
import { loadPausedSources, loadSearches } from "@/server/queries";
import { RunSearchButton } from "./run-search-button";
import { SearchRowActions } from "./search-row-actions";

export const metadata: Metadata = { title: "Searches" };

const SOURCE_LABEL: Record<string, string> = { linkedin: "LinkedIn", greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby" };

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
      <Suspense fallback={<Loading />}>
        <SearchList />
      </Suspense>
    </>
  );
}

async function SearchList() {
  const [searches, paused] = await Promise.all([loadSearches(), loadPausedSources()]);
  if (!searches.length) {
    return (
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle>No searches yet</CardTitle>
          <CardDescription>
            Start with a LinkedIn search for your role, then add the companies you&apos;d most like to work at through their
            Greenhouse, Lever or Ashby boards.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  return (
    <div className="grid gap-4">
      {searches.map((s) => {
        let summary = "Invalid query: edit to fix";
        let filters: string[] = [];
        try {
          const q = parseSearchQuery(s.source, s.query);
          summary =
            q.source === "linkedin"
              ? `“${q.query.keywords}”${q.query.location ? ` in ${q.query.location}` : ""}${q.query.remote ? " · remote" : ""} · last ${q.query.postedWithin}`
              : q.query.boards.join(", ");
          const f = q.query.filters;
          filters = [
            f.titleInclude.length ? `title: ${f.titleInclude.join(" / ")}` : "",
            f.titleExclude.length ? `not: ${f.titleExclude.join(" / ")}` : "",
            f.locationInclude.length ? `location: ${f.locationInclude.join(" / ")}` : "",
            f.remoteOnly ? "remote only" : "",
            f.maxAgeDays ? `≤ ${f.maxAgeDays} days old` : "",
          ].filter(Boolean);
        } catch {}
        return (
          <Card key={s.id}>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
              <div className="grid gap-1">
                <CardTitle className="flex flex-wrap items-center gap-2">
                  {s.name}
                  <Badge variant="outline">{SOURCE_LABEL[s.source] ?? s.source}</Badge>
                  {!s.enabled && <Badge variant="secondary">Paused</Badge>}
                  {s.autoApply && <Badge variant="outline">Auto-apply ≥ {s.minScore}%</Badge>}
                  {paused.has(s.source) && (
                    <Badge variant="outline" className="text-warning">
                      Waiting for {SOURCE_LABEL[s.source] ?? s.source} until{" "}
                      {paused.get(s.source)!.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription>{summary}</CardDescription>
                {filters.length > 0 && <p className="text-xs text-muted-foreground">{filters.join(" · ")}</p>}
              </div>
              <div className="flex items-center gap-1">
                <Link href={`/searches/${s.id}`} className={buttonVariants({ variant: "ghost", size: "icon-sm" })} aria-label="Edit">
                  <Pencil />
                </Link>
                <SearchRowActions id={s.id} enabled={s.enabled} />
              </div>
            </CardHeader>
            <CardContent className="grid gap-3">
              <p className="text-sm text-muted-foreground">
                Every {s.intervalHours}h · last run {ago(s.lastRunAt)}
                {s.lastRunStats &&
                  ` · ${s.lastRunStats.fetched} found, ${s.lastRunStats.kept} matched filters, ${s.lastRunStats.added} new`}
                {s.waiting > 0 && ` · ${s.waiting} waiting for descriptions`}
              </p>
              {s.lastError && <p className="text-xs whitespace-pre-wrap text-destructive">{s.lastError}</p>}
              <RunSearchButton searchId={s.id} />
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
