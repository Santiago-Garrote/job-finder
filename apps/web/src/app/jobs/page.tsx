import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { JOB_TABS, loadJobs, type JobTab } from "@/server/queries";
import { ApplyMethodBadge } from "./apply-method";
import { FetchAll } from "./fetch-all";
import { JobActions } from "./job-actions";
import { JobTerms } from "./job-terms";
import { Score } from "./score";

export const metadata: Metadata = { title: "Jobs" };

const TAB_LABEL: Record<JobTab, string> = {
  new: "New",
  unfetched: "Unfetched",
  unchecked: "Unchecked",
  shortlisted: "Shortlisted",
  applied: "Applied",
  skipped: "Skipped",
  all: "All",
};

export default function JobsPage({ searchParams }: PageProps<"/jobs">) {
  return (
    <>
      <PageHeader title="Jobs" description="Everything your searches found, best matches first." />
      <Suspense fallback={<Loading />}>
        <JobList searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function JobList({ searchParams }: { searchParams: PageProps<"/jobs">["searchParams"] }) {
  const { status } = await searchParams;
  const tab: JobTab = JOB_TABS.includes(status as JobTab) ? (status as JobTab) : "new";
  const { rows, counts, unfetched, unchecked } = await loadJobs(tab);
  const total = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);

  return (
    <div className="grid gap-4">
      <nav className="flex flex-wrap gap-1 text-sm" aria-label="Job status">
        {JOB_TABS.map((t) => (
          <Link
            key={t}
            href={t === "new" ? "/jobs" : `/jobs?status=${t}`}
            className={cn(
              "rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground",
              t === tab && "bg-muted text-foreground",
            )}
          >
            {TAB_LABEL[t]} <span className="tabular-nums opacity-70">{t === "all" ? total : t === "unfetched" ? unfetched : t === "unchecked" ? unchecked : (counts[t] ?? 0)}</span>
          </Link>
        ))}
      </nav>
      {tab === "unfetched" && <FetchAll kind="descriptions" count={unfetched} />}
      {tab === "unchecked" && <FetchAll kind="checks" count={unchecked} />}
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {total === 0 ? (
                <>
                  No jobs yet. <Link href="/searches" className="text-primary underline-offset-4 hover:underline">Create a search</Link> and run it.
                </>
              ) : (
                "Nothing here."
              )}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-16">Match</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead className="hidden w-56 md:table-cell">Location</TableHead>
                  <TableHead className="hidden sm:table-cell">Posted</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((j) => (
                  <TableRow key={j.id}>
                    <TableCell>
                      <Score score={j.matchScore} analyzed={j.analyzed} failed={j.analyzeAttempts >= 3} />
                    </TableCell>
                    <TableCell className="min-w-64 whitespace-normal">
                      <Link href={`/jobs/${j.id}`} className="font-medium hover:underline">
                        {j.title}
                      </Link>
                      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                        <span>{j.company}</span>
                        <span>· {j.source}</span>
                        <ApplyMethodBadge method={j.applyMethod} />
                        <JobTerms engagement={j.engagement} pay={j.pay} />
                        {j.cvs > 0 && <Badge variant="secondary">{j.cvs} CV{j.cvs > 1 ? "s" : ""}</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className="hidden max-w-56 truncate text-muted-foreground md:table-cell" title={j.location ?? ""}>
                      {j.remote && <Badge variant="outline" className="mr-1">Remote</Badge>}
                      {j.location}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">{ago(j.postedAt ?? j.discoveredAt)}</TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        <JobActions id={j.id} status={j.status} />
                        <a href={j.url} target="_blank" rel="noreferrer" aria-label="Open posting" title="Open posting" className="p-1 text-muted-foreground hover:text-foreground">
                          <ExternalLink className="size-4" />
                        </a>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
