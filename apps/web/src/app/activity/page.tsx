import { ArrowRight, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TONE_CLASS } from "@/lib/application-status";
import { cn } from "@/lib/utils";
import { ACTIVITY_FILTERS, loadActivity, type ActivityFilter } from "@/server/queries";
import { AutoRefresh } from "./auto-refresh";

export const metadata: Metadata = { title: "Action log" };

export default function ActivityPage({ searchParams }: PageProps<"/activity">) {
  return (
    <>
      <PageHeader title="Action log" description="What the worker did, as it happens: searches, scoring, every application step, replies and handoffs. Kept for 30 days." />
      <Suspense fallback={<Loading />}>
        <ActivityList searchParams={searchParams} />
      </Suspense>
    </>
  );
}

type Row = Awaited<ReturnType<typeof loadActivity>>["rows"][number];

const LEVEL = {
  error: { label: "Error", tone: "destructive" },
  warn: { label: "Warning", tone: "warning" },
} as const;

/**
 * Lines come newest first; a line's steps (indented in the log) are kept under it, in
 * the order they happened, so an application reads top to bottom.
 */
function groups(rows: Row[]): Row[][] {
  const out: Row[][] = [];
  let steps: Row[] = [];
  for (const row of rows) {
    if (row.detail) {
      steps.unshift(row);
      continue;
    }
    out.push([row, ...steps]);
    steps = [];
  }
  // Steps whose first line fell past the limit.
  if (steps.length) out.push(steps);
  return out;
}

const day = (d: Date) => d.toLocaleDateString("en", { weekday: "long", month: "short", day: "numeric" });
const time = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

async function ActivityList({ searchParams }: { searchParams: PageProps<"/activity">["searchParams"] }) {
  const params = await searchParams;
  const filter: ActivityFilter = ACTIVITY_FILTERS.includes(params.filter as ActivityFilter) ? (params.filter as ActivityFilter) : "all";
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const applicationId = typeof params.application === "string" && /^[0-9a-f-]{36}$/.test(params.application) ? params.application : undefined;
  const { rows, problemsToday } = await loadActivity({ filter, q: q || undefined, applicationId });
  const href = (next: Partial<{ filter: string; q: string }>) => {
    const p = new URLSearchParams({ ...(filter !== "all" && { filter }), ...(q && { q }), ...next });
    if (p.get("filter") === "all") p.delete("filter");
    return p.size ? `/activity?${p}` : "/activity";
  };

  let lastDay = "";
  return (
    <div className="grid gap-4">
      <AutoRefresh />
      <div className="flex flex-wrap items-center gap-2">
        <nav className="flex gap-1 text-sm" aria-label="Show">
          {ACTIVITY_FILTERS.map((f) => (
            <Link
              key={f}
              href={href({ filter: f })}
              className={cn("rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground", f === filter && "bg-muted text-foreground")}
            >
              {f === "all" ? "Everything" : "Problems"}
              {f === "problems" && problemsToday > 0 && <span className="tabular-nums opacity-70"> {problemsToday} today</span>}
            </Link>
          ))}
        </nav>
        <form action="/activity" className="ml-auto flex w-full gap-2 sm:w-72">
          {filter !== "all" && <input type="hidden" name="filter" value={filter} />}
          <Input name="q" defaultValue={q} placeholder="Search: a company, “captcha”…" aria-label="Search the activity" />
          <Button type="submit" size="icon" variant="outline" aria-label="Search">
            <Search />
          </Button>
        </form>
      </div>
      {applicationId && (
        <p className="text-sm text-muted-foreground">
          Only one application.{" "}
          <Link href={href({})} className="text-primary underline-offset-4 hover:underline">
            Show everything
          </Link>
        </p>
      )}

      <Card>
        <CardContent className="grid gap-1 text-sm">
          {rows.length === 0 && <p className="text-muted-foreground">{q || filter !== "all" ? "Nothing matches." : "Nothing yet: the worker writes here as it works."}</p>}
          {groups(rows).map((g) => {
            const [first] = g;
            const heading = day(first!.at) !== lastDay ? day(first!.at) : null;
            lastDay = day(first!.at);
            const link = g.find((r) => r.applicationId) ?? g.find((r) => r.jobId);
            return (
              <div key={first!.id}>
                {heading && <h2 className="mt-3 mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase first:mt-0">{heading}</h2>}
                <div className="grid gap-0.5 border-b border-border py-2 last:border-0">
                  {g.map((r) => (
                    <div key={r.id} className={cn("grid grid-cols-[4.5rem_1fr] gap-2", r.detail && "text-muted-foreground")}>
                      <span className="text-xs tabular-nums text-muted-foreground">{time(r.at)}</span>
                      <span className={cn("min-w-0 break-words", r.detail && "border-l border-border pl-3")}>
                        {r.level !== "info" && (
                          <span className={cn("mr-2 rounded px-1.5 py-0.5 text-[11px] font-medium", TONE_CLASS[LEVEL[r.level].tone])}>{LEVEL[r.level].label}</span>
                        )}
                        <span className={cn(r.level === "error" && "text-foreground")}>{r.message}</span>
                      </span>
                    </div>
                  ))}
                  {link && (
                    <Link
                      href={link.applicationId ? `/applications/${link.applicationId}` : `/jobs/${link.jobId}`}
                      className="ml-[5rem] flex w-fit items-center gap-1 text-xs text-primary underline-offset-4 hover:underline"
                    >
                      {link.company ? `${link.company}: ${link.title}` : link.applicationId ? "The application" : "The job"} <ArrowRight className="size-3" />
                    </Link>
                  )}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
