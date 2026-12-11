import { parseSearchQuery } from "@jf/discovery";
import { Pencil } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ago } from "@/lib/format";
import { firstHuntId, jobHunt } from "@jf/db";
import { asc } from "drizzle-orm";
import { MoveSearch } from "@/app/hunts/[id]/hunt-form";
import { db } from "@/server/db";
import { loadPausedSources, loadSearches } from "@/server/queries";
import { RunSearchButton } from "./run-search-button";
import { SearchRowActions } from "./search-row-actions";
import { ENGAGEMENT_LABEL, SOURCE_LABEL } from "./search-value";

/** Search cards: every search, or one hunt's (the Searches tab of /hunts/[id]). */
export async function SearchList({ hunt }: { hunt?: { id: string; first: boolean } } = {}) {
  const [searches, paused, hunts, first] = await Promise.all([
    loadSearches(hunt),
    loadPausedSources(),
    db.select({ id: jobHunt.id, name: jobHunt.name }).from(jobHunt).orderBy(asc(jobHunt.createdAt)),
    firstHuntId(db),
  ]);
  if (!searches.length) {
    return (
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle>No searches yet</CardTitle>
          <CardDescription>
            Start with a LinkedIn search for your role, then add the companies you&apos;d most like to work at through their
            Greenhouse, Lever or Ashby boards. For freelance and contract work, add Freelancer.com projects, the Hacker News
            hiring thread, or LinkedIn with its job type set to contract or part-time.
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
              ? `“${q.query.keywords}”${q.query.location ? ` in ${q.query.location}` : ""}${q.query.remote ? " · remote" : ""}${q.query.jobTypes.length ? ` · ${q.query.jobTypes.map((t) => ENGAGEMENT_LABEL[t].toLowerCase()).join(" / ")}` : ""} · last ${q.query.postedWithin}`
              : q.source === "freelancer"
                ? `${[q.query.skills.join(", "), q.query.keywords && `“${q.query.keywords}”`].filter(Boolean).join(" · ")}${q.query.projectTypes.length === 1 ? ` · ${q.query.projectTypes[0]} price` : ""}`
                : q.source === "hackernews"
                  ? q.query.keywords.length
                    ? `posts mentioning ${q.query.keywords.join(" / ")}`
                    : "every post this month"
                  : q.source === "weworkremotely"
                    ? q.query.categories.join(", ")
                    : q.query.boards.join(", ");
          const f = q.query.filters;
          filters = [
            f.titleInclude.length ? `title: ${f.titleInclude.join(" / ")}` : "",
            f.titleExclude.length ? `not: ${f.titleExclude.join(" / ")}` : "",
            f.locationInclude.length ? `location: ${f.locationInclude.join(" / ")}` : "",
            f.remoteOnly ? "remote only" : "",
            f.maxAgeDays ? `≤ ${f.maxAgeDays} days old` : "",
            f.engagement.length ? f.engagement.map((e) => ENGAGEMENT_LABEL[e].toLowerCase()).join(" / ") : "",
            f.minPayUsd ? `≥ $${f.minPayUsd.toLocaleString("en")}/${f.minPayPer}` : "",
            f.minProjectUsd ? `budget ≥ $${f.minProjectUsd.toLocaleString("en")}` : "",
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
                  {s.autoApply && <Badge variant="outline">{s.source === "freelancer" ? "Auto-bid" : "Auto-apply"} ≥ {s.minScore}%</Badge>}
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
              {/* Which hunt it finds jobs for (a search without one belongs to the first). */}
              {hunts.length > 1 && <MoveSearch searchId={s.id} huntId={s.huntId ?? first ?? ""} hunts={hunts} />}
            </CardHeader>
            <CardContent className="grid gap-3">
              <p className="text-sm text-muted-foreground">
                Every {s.intervalHours}h · last run {ago(s.lastRunAt)}
                {s.lastRunStats &&
                  ` · ${s.lastRunStats.fetched} found, ${s.lastRunStats.kept} matched filters, ${s.lastRunStats.added} new`}
                {s.waiting > 0 && ` · ${s.waiting} waiting to be fetched`}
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
