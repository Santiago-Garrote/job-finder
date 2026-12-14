import { GHOST_DAYS } from "@jf/core";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { UnmatchedMailCard } from "@/app/applications/unmatched-mail";
import { JobActions } from "@/app/jobs/job-actions";
import { Score } from "@/app/jobs/score";
import { MetricsSection } from "@/app/metrics";
import { Loading, PageHeader } from "@/components/page-header";
import { PendingQuestions } from "@/components/pending-questions";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { APPLICATION_STATUS, EVENT_TYPE, TONE_CLASS } from "@/lib/application-status";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { loadHunt, loadHuntMetrics, loadJobSearchApplications, loadJobsToReview, type HuntRef, type JobSearchApplication } from "@/server/job-search-queries";
import { loadPendingQuestions, loadUnmatchedMail } from "@/server/queries";
import { SearchChat } from "@/app/searches/search-chat";
import { SearchList } from "@/app/searches/search-list";
import { HuntForm } from "./hunt-form";
import { Briefcase, ChartColumn, CircleCheck, Clock, LayoutDashboard, MessagesSquare, Search as SearchIcon, Send } from "lucide-react";
import { SectionRail, type RailGroup, type RailItem } from "@/components/section-rail";

export const metadata: Metadata = { title: "Job search" };

/** A hunt's sections, like a campaign's (see /campaigns/[id]), grouped in the rail. */
const TABS = ["overview", "searches", "jobs", "send", "waiting", "chats", "closed", "results"] as const;
type Tab = (typeof TABS)[number];

/** Titles of the application lists. */
const STEP: Record<"send" | "waiting" | "closed" | "talking", { label: string; hint: string }> = {
  send: { label: "To send", hint: "Not sent yet: queued, dry runs, and the ones that stopped for you (a captcha, questions, an account, a site to finish)." },
  waiting: { label: "Waiting", hint: `Sent, no answer from a person yet. After ${GHOST_DAYS} days without one it counts as no reply.` },
  closed: { label: "Closed", hint: "Offers, rejections, no reply, withdrawn, and applications that never went (the posting closed, already applied…)." },
  talking: { label: "Chats", hint: "A company answered and it's still open: a reply, an assessment, an interview. Emails it couldn't place are above." },
};

/** Section names from before (and from the Applications page before hunts): where each lands now. */
const OLD_TABS: Record<string, Tab> = {
  setup: "overview",
  all: "overview",
  find: "jobs",
  talking: "chats",
  applications: "send",
  attention: "send",
  queued: "send",
  dry_run: "send",
  submitted: "waiting",
};

const SOURCE_LABEL: Record<string, string> = {
  linkedin: "LinkedIn",
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workable: "Workable",
  manual: "Manual",
  freelancer: "Freelancer.com",
  hackernews: "Hacker News",
  weworkremotely: "We Work Remotely",
};

export default function HuntPage({ params, searchParams }: PageProps<"/hunts/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      <Hunt params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Hunt({ params, searchParams }: Pick<PageProps<"/hunts/[id]">, "params" | "searchParams">) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  // ?tab=waiting was the Applications tab's filter.
  const raw = sp.tab === "applications" && typeof sp.show === "string" ? sp.show : String(sp.tab);
  const tab: Tab = TABS.includes(raw as Tab) ? (raw as Tab) : (OLD_TABS[raw] ?? "overview");
  const data = await loadHunt(id);
  if (!data) notFound();
  const { hunt: h, ref } = data;
  const [apps, find] = await Promise.all([loadJobSearchApplications(ref), loadJobsToReview({ hunt: ref, limit: 1 })]);
  const n = (step: string) => apps.filter((a) => a.step === step).length;
  const href = (t: Tab) => `/hunts/${h.id}${t === "overview" ? "" : `?tab=${t}`}`;
  const item = (key: Tab, label: string, icon: React.ReactNode, count?: number, urgent?: boolean): RailItem => ({ key, label, href: href(key), icon, count, urgent });
  const groups: RailGroup[] = [
    { label: "Setup", items: [item("overview", "Overview", <LayoutDashboard />), item("searches", "Queries", <SearchIcon />, data.searches.length)] },
    {
      label: "Pipeline",
      items: [
        item("jobs", "Jobs", <Briefcase />, find.total),
        item("send", "To send", <Send />, n("send"), true),
        item("waiting", "Waiting", <Clock />, n("waiting")),
        item("chats", "Chats", <MessagesSquare />, n("talking"), true),
        item("closed", "Closed", <CircleCheck />, n("closed")),
      ],
    },
    { label: "Learn", items: [item("results", "Results", <ChartColumn />)] },
  ];

  return (
    <>
      <SectionRail groups={groups} active={tab}>
        <PageHeader title={h.name} description={<>{h.goal || "Job hunt"}{h.paused ? " · paused: its queries don't run and nothing is applied to by itself" : ""}</>} />
        {tab === "overview" && <Overview data={data} apps={apps} toReview={find.total} />}
        {tab === "searches" && <Searches huntId={h.id} hunt={ref} />}
        {tab === "jobs" && <Find hunt={ref} source={typeof sp.source === "string" ? sp.source : ""} min={Number(sp.min) || 0} />}
        {tab === "send" && <ToSend rows={apps.filter((a) => a.step === "send")} />}
        {(tab === "waiting" || tab === "closed") && <StepList tab={tab} rows={apps.filter((a) => a.step === tab)} />}
        {tab === "chats" && <StepList tab="talking" rows={apps.filter((a) => a.step === "talking")} />}
        {tab === "results" && <Results hunt={ref} />}
      </SectionRail>
    </>
  );
}

async function Results({ hunt }: { hunt: HuntRef }) {
  const { metrics, cap } = await loadHuntMetrics(hunt);
  return (
    <div className="grid gap-4">
      <MetricsSection metrics={metrics} cap={cap} />
      <p className="text-xs text-muted-foreground">
        How much of applying runs without you, across every hunt:{" "}
        <Link href="/automation" className="underline">
          Automation
        </Link>
        .
      </p>
    </div>
  );
}

/** The hunt itself, and what needs you in it right now. */
async function Overview({ data, apps, toReview }: { data: NonNullable<Awaited<ReturnType<typeof loadHunt>>>; apps: JobSearchApplication[]; toReview: number }) {
  const { hunt: h, settings } = data;
  const questions = await loadPendingQuestions();
  const needYou = apps.filter((a) => a.status === "needs_attention" || a.status === "external").length;
  const n = (step: string) => apps.filter((a) => a.step === step).length;
  const link = (q: string) => `/hunts/${h.id}?${q}`;
  const items = [
    { label: "Questions to answer", value: questions.length, href: link("tab=send"), hint: "Forms asked something your profile has no answer for" },
    { label: "Applications that need you", value: needYou, href: link("tab=send"), hint: "A captcha, an account, a site to finish" },
    { label: "Chats", value: n("talking"), href: link("tab=chats"), hint: "A company answered and it's open" },
    { label: "Jobs to review", value: toReview, href: link("tab=jobs"), hint: "Found, not applied to" },
    { label: "Waiting for an answer", value: n("waiting"), href: link("tab=waiting"), hint: "Sent, nothing from a person yet" },
  ];
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {items.map((i) => (
          <Link key={i.label} href={i.href} className="grid gap-0.5 rounded-lg border bg-card p-3 hover:bg-muted">
            <span className="text-xs text-muted-foreground">{i.label}</span>
            <span className="text-2xl font-semibold tabular-nums">{i.value}</span>
            <span className="text-xs text-muted-foreground">{i.hint}</span>
          </Link>
        ))}
      </div>
      <HuntForm hunt={h} />
      <Card>
        <CardHeader>
          <CardTitle>Applying</CardTitle>
          <CardDescription>
            Shared by every search. Auto-apply is <span className="font-medium text-foreground">{settings.enabled ? "on" : "off"}</span>
            {settings.dryRun ? ", in dry run (forms are filled, nothing is submitted)" : ""}. Email applications: {settings.email.dryRun ? "dry run" : "sent for real"}. Freelancer.com bids:{" "}
            {settings.bidding.enabled ? (settings.bidding.dryRun ? "dry run" : "placed for real") : "off"}. What applications may claim comes from your profile.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Link href="/settings" className={buttonVariants({ size: "sm", variant: "outline" })}>
            Caps, dry run and switches
          </Link>
          <Link href="/profile" className={buttonVariants({ size: "sm", variant: "outline" })}>
            Profile
          </Link>
          <Link href="/tailor" className={buttonVariants({ size: "sm", variant: "outline" })}>
            Tailor a CV
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}

/** The hunt's searches, with everything the Searches page has, and the AI planning them for this hunt. */
function Searches({ huntId, hunt }: { huntId: string; hunt: HuntRef }) {
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2">
        <Link href={`/searches/new?hunt=${huntId}`} className={buttonVariants({ size: "sm" })}>
          New query
        </Link>
      </div>
      <SearchChat huntId={huntId} />
      <Suspense fallback={<Loading />}>
        <SearchList hunt={hunt} />
      </Suspense>
    </div>
  );
}

async function Find({ hunt, source, min }: { hunt: HuntRef; source: string; min: number }) {
  const { rows, total, sources } = await loadJobsToReview({ hunt, source: source || undefined, minScore: min || undefined, limit: 100 });
  const link = (patch: { source?: string; min?: number }) => {
    const q = new URLSearchParams({ tab: "jobs" });
    const s = patch.source ?? source;
    const m = patch.min ?? min;
    if (s) q.set("source", s);
    if (m) q.set("min", String(m));
    return `/hunts/${hunt.id}?${q}`;
  };
  const chip = (active: boolean) => cn("rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted", active && "bg-muted text-foreground");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Jobs to review ({total})</CardTitle>
        <CardDescription>Jobs this search's queries found that you haven't applied to, best match first. Shortlist or skip them; queries with auto-apply queue good matches by themselves.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-xs text-muted-foreground">Source</span>
          <Link href={link({ source: "" })} className={chip(!source)}>
            All
          </Link>
          {sources.map((s) => (
            <Link key={s.source} href={link({ source: s.source })} className={chip(source === s.source)}>
              {SOURCE_LABEL[s.source] ?? s.source} <span className="opacity-70">{s.n}</span>
            </Link>
          ))}
          <span className="mr-1 ml-4 text-xs text-muted-foreground">Score</span>
          {[0, 50, 70, 85].map((m) => (
            <Link key={m} href={link({ min: m })} className={chip(min === m)}>
              {m ? `${m}+` : "Any"}
            </Link>
          ))}
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing to look at.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16">Score</TableHead>
                <TableHead>Job</TableHead>
                <TableHead className="hidden sm:table-cell">Source</TableHead>
                <TableHead className="hidden w-24 sm:table-cell">Found</TableHead>
                <TableHead className="w-20" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((j) => (
                <TableRow key={j.id}>
                  <TableCell>
                    <Score score={j.matchScore} analyzed={j.analyzed} />
                  </TableCell>
                  <TableCell>
                    <Link href={`/jobs/${j.id}`} className="font-medium hover:underline">
                      {j.title}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {j.company}
                      {j.location ? ` · ${j.location}` : ""}
                      {j.status === "shortlisted" && <Badge className={cn("ml-2", TONE_CLASS.success)}>shortlisted</Badge>}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-xs sm:table-cell">{SOURCE_LABEL[j.source] ?? j.source}</TableCell>
                  <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{ago(j.discoveredAt)}</TableCell>
                  <TableCell>
                    <JobActions id={j.id} status={j.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {total > rows.length && (
          <p className="text-xs text-muted-foreground">
            Showing the best {rows.length} of {total}.{" "}
            <Link href="/jobs" className="underline">
              All jobs
            </Link>
          </p>
        )}
      </CardContent>
    </Card>
  );
}

const jobCell = (a: JobSearchApplication) => (
  <TableCell>
    <Link href={`/applications/${a.id}`} className="font-medium hover:underline">
      {a.company}
    </Link>
    <div className="text-xs text-muted-foreground">
      {a.title} · {SOURCE_LABEL[a.source] ?? a.source}
    </div>
  </TableCell>
);

async function ToSend({ rows }: { rows: JobSearchApplication[] }) {
  const questions = await loadPendingQuestions();
  // What needs you first, then what goes by itself.
  const order = ["needs_attention", "external", "failed", "dry_run", "in_progress", "queued"];
  const sorted = [...rows].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  return (
    <div className="grid gap-4">
      <PendingQuestions questions={questions} />
      <Card>
        <CardHeader>
          <CardTitle>To send ({rows.length})</CardTitle>
          <CardDescription>{STEP.send.hint}</CardDescription>
        </CardHeader>
        <CardContent>
          {sorted.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing waiting.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Application</TableHead>
                  <TableHead className="w-32">Status</TableHead>
                  <TableHead className="hidden md:table-cell">What it needs</TableHead>
                  <TableHead className="hidden w-24 sm:table-cell">When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((a) => {
                  const s = APPLICATION_STATUS[a.status] ?? { label: a.status, tone: "muted" as const };
                  return (
                    <TableRow key={a.id}>
                      {jobCell(a)}
                      <TableCell>
                        <Badge className={TONE_CLASS[s.tone]}>{s.label}</Badge>
                      </TableCell>
                      <TableCell className="hidden max-w-md text-xs whitespace-normal text-muted-foreground md:table-cell">
                        <span className="line-clamp-2">{a.handoff && a.handoff.state !== "done" ? a.handoff.note : (a.error ?? "")}</span>
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{ago(a.lastAttemptAt ?? a.createdAt)}</TableCell>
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

async function StepList({ tab, rows }: { tab: "waiting" | "talking" | "closed"; rows: JobSearchApplication[] }) {
  const unmatched = tab === "talking" ? await loadUnmatchedMail() : null;
  const now = Date.now();
  const days = (d: Date | null) => (d ? Math.floor((now - d.getTime()) / 86_400_000) : null);
  return (
    <div className="grid gap-4">
      {unmatched && <UnmatchedMailCard mails={unmatched.mails} apps={unmatched.apps} />}
      <Card>
        <CardHeader>
          <CardTitle>
            {STEP[tab].label} ({rows.length})
          </CardTitle>
          <CardDescription>{STEP[tab].hint}</CardDescription>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nobody here.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Application</TableHead>
                  <TableHead className="w-32">{tab === "closed" ? "Outcome" : "Latest"}</TableHead>
                  {tab === "waiting" ? (
                    <>
                      <TableHead className="hidden w-24 sm:table-cell">Sent</TableHead>
                      <TableHead className="w-36">Waiting</TableHead>
                    </>
                  ) : (
                    <TableHead className="hidden md:table-cell">{tab === "closed" ? "Why" : "What it said"}</TableHead>
                  )}
                  {tab !== "waiting" && <TableHead className="hidden w-24 sm:table-cell">When</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((a) => {
                  const ev = a.latest ? EVENT_TYPE[a.latest.type] : null;
                  const notSent = a.status === "cancelled";
                  const waited = days(a.submittedAt);
                  return (
                    <TableRow key={a.id}>
                      {jobCell(a)}
                      <TableCell>
                        {notSent ? (
                          <Badge className={TONE_CLASS.muted}>Not sent</Badge>
                        ) : ev ? (
                          <Badge className={TONE_CLASS[ev.tone]}>{ev.label}</Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">nothing yet</span>
                        )}
                      </TableCell>
                      {tab === "waiting" ? (
                        <>
                          <TableCell className="hidden text-xs sm:table-cell">{a.submittedAt?.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" })}</TableCell>
                          <TableCell className="text-xs">
                            {waited === null ? "" : `${waited} day${waited === 1 ? "" : "s"}`}
                            {waited !== null && <span className="text-muted-foreground"> · no reply in {Math.max(0, GHOST_DAYS - waited)}</span>}
                          </TableCell>
                        </>
                      ) : (
                        <TableCell className="hidden max-w-md text-xs whitespace-normal text-muted-foreground md:table-cell">
                          <span className="line-clamp-2">{notSent ? (a.error ?? "") : (a.latest?.note ?? "")}</span>
                        </TableCell>
                      )}
                      {tab !== "waiting" && <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{ago(a.latest?.at ?? a.lastAttemptAt ?? a.createdAt)}</TableCell>}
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
