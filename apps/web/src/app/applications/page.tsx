import { SYSTEM_LABEL, type ApplySystem } from "@jf/apply";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { APPLICATION_STATUS, EVENT_TYPE, TONE_CLASS } from "@/lib/application-status";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { LevelTag } from "@/components/level-tag";
import { PendingQuestions } from "@/components/pending-questions";
import { APPLICATION_TABS, loadApplications, loadPendingQuestions, loadUnmatchedMail, type ApplicationTab } from "@/server/queries";
import { UnmatchedMailCard } from "./unmatched-mail";

export const metadata: Metadata = { title: "Applications" };

const TAB_LABEL: Record<ApplicationTab, string> = {
  attention: "Needs you",
  queued: "Queued",
  submitted: "Sent",
  dry_run: "Dry runs",
  all: "All",
};

export default function ApplicationsPage({ searchParams }: PageProps<"/applications">) {
  return (
    <>
      <PageHeader
        title="Applications"
        description="Everything sent with Easy Apply, plus dry runs and the ones that stopped for you to look at."
      />
      <Suspense fallback={<Loading />}>
        <ApplicationList searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function ApplicationList({ searchParams }: { searchParams: PageProps<"/applications">["searchParams"] }) {
  const { tab: raw } = await searchParams;
  const tab: ApplicationTab = APPLICATION_TABS.includes(raw as ApplicationTab) ? (raw as ApplicationTab) : "all";
  const [{ rows, counts }, questions, unmatched] = await Promise.all([loadApplications(tab), loadPendingQuestions(), loadUnmatchedMail()]);

  return (
    <div className="grid gap-4">
      <PendingQuestions questions={questions} />
      <UnmatchedMailCard mails={unmatched.mails} apps={unmatched.apps} />
      <nav className="flex flex-wrap gap-1 text-sm" aria-label="Application status">
        {APPLICATION_TABS.map((t) => (
          <Link
            key={t}
            href={t === "all" ? "/applications" : `/applications?tab=${t}`}
            className={cn("rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground", t === tab && "bg-muted text-foreground")}
          >
            {TAB_LABEL[t]} <span className="tabular-nums opacity-70">{counts[t]}</span>
          </Link>
        ))}
      </nav>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {counts.all === 0 ? (
                <>
                  Nothing yet. Open a job and use <span className="font-medium">Apply on LinkedIn</span>, or turn on auto-apply for a search.
                </>
              ) : (
                "Nothing here."
              )}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-28">Status</TableHead>
                  <TableHead>Job</TableHead>
                  <TableHead className="hidden md:table-cell">Note</TableHead>
                  <TableHead className="hidden w-32 sm:table-cell">When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((a) => {
                  const s = APPLICATION_STATUS[a.status]!;
                  // The latest reply or step after applying (from the inbox or added by hand).
                  const stage = a.stage ? EVENT_TYPE[a.stage] : undefined;
                  return (
                    <TableRow key={a.id}>
                      <TableCell>
                        <span className={cn("rounded-md px-2 py-0.5 text-xs font-medium", TONE_CLASS[s.tone])}>{s.label}</span>
                        {stage && (
                          <span className={cn("mt-1 block w-fit rounded-md px-2 py-0.5 text-xs", TONE_CLASS[stage.tone])}>
                            {stage.label}
                          </span>
                        )}
                        <LevelTag level={a.level} status={a.status} className="mt-1 block" />
                      </TableCell>
                      <TableCell className="min-w-56 whitespace-normal">
                        <Link href={`/applications/${a.id}`} className="font-medium hover:underline">
                          {a.title}
                        </Link>
                        <div className="text-xs text-muted-foreground">
                          {a.company}
                          {a.matchScore != null && ` · ${Math.round(a.matchScore)}% match`}
                          {a.applySystem && ` · ${SYSTEM_LABEL[a.applySystem as ApplySystem] ?? a.applySystem}`}
                        </div>
                      </TableCell>
                      <TableCell className="hidden max-w-80 truncate text-xs text-muted-foreground md:table-cell" title={a.error ?? ""}>
                        {a.error}
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground sm:table-cell">
                        {ago(a.submittedAt ?? a.lastAttemptAt ?? a.createdAt)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
