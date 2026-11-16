import type { HelpKind } from "@jf/db";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AUTOMATION_LEVEL, TONE_CLASS } from "@/lib/application-status";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AUTOMATION_PERIODS, loadAutomation, type AutomationPeriod } from "@/server/queries";

export const metadata: Metadata = { title: "Automation" };

const PERIOD_LABEL: Record<AutomationPeriod, string> = { "7": "Last 7 days", "30": "Last 30 days", all: "All time" };

/** What each kind of help asks of you, and where you give it. */
const HELP: Record<HelpKind, { label: string; what: string; href: string }> = {
  questions: { label: "Questions", what: "A required question your profile has no truthful answer for.", href: "/applications?tab=attention" },
  captcha: { label: "Captcha", what: "The form is filled up to a captcha only a person may solve.", href: "/applications?tab=attention" },
  account: { label: "Site account", what: "The company's site wants you to sign in or sign up once.", href: "/applications?tab=attention" },
  finish: { label: "Finish the form", what: "The site's flow beat the bot; it got the form as far as it could.", href: "/applications?tab=attention" },
  manual: { label: "Apply yourself", what: "No automatic way in: no application page or email found, or a system it doesn't fill.", href: "/applications?tab=attention" },
  confirm: { label: "Did it go through?", what: "Submit was pressed but the page never confirmed it.", href: "/applications?tab=attention" },
  gave_up: { label: "Failed every retry", what: `It errored on every automatic retry, so it's yours to finish.`, href: "/applications?tab=attention" },
  login: { label: "LinkedIn login", what: "Your LinkedIn session expired: run pnpm linkedin:login.", href: "/settings" },
  security_check: { label: "LinkedIn security check", what: "LinkedIn showed a checkpoint, so auto-apply was paused.", href: "/settings" },
};

const WAY_LABEL: Record<string, string> = { linkedin: "LinkedIn (Easy Apply)", sites: "Company sites & email", freelancer: "Freelancer.com bids" };

const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "—");

export default function AutomationPage({ searchParams }: PageProps<"/automation">) {
  return (
    <>
      <PageHeader
        title="Automation"
        description="How much of applying runs without you: of every attempt the worker finished, how many stopped for your help, and what for."
      />
      <Suspense fallback={<Loading />}>
        <Automation searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Automation({ searchParams }: { searchParams: PageProps<"/automation">["searchParams"] }) {
  const { period: raw } = await searchParams;
  const period: AutomationPeriod = AUTOMATION_PERIODS.includes(raw as AutomationPeriod) ? (raw as AutomationPeriod) : "30";
  const { totals: t, byKind, byWay, perDay, recent, byLevel } = await loadAutomation(period);
  const auto = t.attempts - t.helped;

  const tiles = [
    { label: "Ran on its own", value: pct(auto, t.attempts), note: `${auto} of ${t.attempts} attempts needed nothing from you` },
    { label: "Needed you", value: String(t.helped), note: `${pct(t.helped, t.attempts)} of attempts` },
    {
      label: "Applications that needed you",
      value: pct(t.applicationsHelped, t.applications),
      note: `${t.applicationsHelped} of ${t.applications} at least once`,
    },
    { label: "Sent or dry run", value: String(t.sent), note: `${pct(t.sent, t.attempts)} of attempts` },
  ];

  return (
    <div className="grid gap-6">
      <nav className="flex flex-wrap gap-1 text-sm" aria-label="Period">
        {AUTOMATION_PERIODS.map((p) => (
          <Link
            key={p}
            href={p === "30" ? "/automation" : `/automation?period=${p}`}
            className={cn("rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground", p === period && "bg-muted text-foreground")}
          >
            {PERIOD_LABEL[p]}
          </Link>
        ))}
      </nav>

      {!t.attempts ? (
        <Card>
          <CardContent className="text-sm text-muted-foreground">No application attempts finished in this period yet.</CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {tiles.map((x) => (
              <Card key={x.label} size="sm">
                <CardHeader>
                  <CardDescription>{x.label}</CardDescription>
                  <p className="text-3xl font-semibold">{x.value}</p>
                  <CardDescription className="text-xs">{x.note}</CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <CardTitle>What it needed you for</CardTitle>
              <CardDescription>
                {t.helped ? `${t.helped} stops out of ${t.attempts} attempts, by reason. The bar is the share of all stops.` : "Nothing: every attempt ran on its own."}
              </CardDescription>
            </CardHeader>
            {t.helped > 0 && (
              <CardContent className="grid gap-4">
                {byKind.map((k) => {
                  const h = HELP[k.help] ?? { label: k.help, what: "", href: "/applications?tab=attention" };
                  return (
                    <div key={k.help} className="grid gap-1">
                      <div className="flex items-baseline justify-between gap-4 text-sm">
                        <Link href={h.href} className="font-medium hover:underline">
                          {h.label}
                        </Link>
                        <span className="tabular-nums text-muted-foreground">
                          {k.n} · {pct(k.n, t.helped)} of stops · {pct(k.n, t.attempts)} of attempts
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-warning" style={{ width: `${(k.n / t.helped) * 100}%` }} />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {h.what}
                        {k.byEmail > 0 && ` ${k.byEmail} later settled by the company's email, without you.`}
                      </p>
                    </div>
                  );
                })}
              </CardContent>
            )}
          </Card>

          <Levels rows={byLevel} />

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>By way of applying</CardTitle>
                <CardDescription>Where help is needed most.</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Way</TableHead>
                      <TableHead className="text-right">Attempts</TableHead>
                      <TableHead className="text-right">Needed you</TableHead>
                      <TableHead className="text-right">On its own</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {byWay.map((w) => (
                      <TableRow key={w.way}>
                        <TableCell>{WAY_LABEL[w.way] ?? w.way}</TableCell>
                        <TableCell className="text-right tabular-nums">{w.attempts}</TableCell>
                        <TableCell className="text-right tabular-nums">{w.helped}</TableCell>
                        <TableCell className="text-right tabular-nums">{pct(w.attempts - w.helped, w.attempts)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
            <PerDay rows={perDay} days={period === "7" ? 7 : 30} />
          </div>

          {recent.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Latest stops</CardTitle>
                <CardDescription>The most recent attempts that needed you, newest first.</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>When</TableHead>
                      <TableHead>Application</TableHead>
                      <TableHead>Needed</TableHead>
                      <TableHead>Why</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recent.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="whitespace-nowrap text-muted-foreground">{ago(r.at)}</TableCell>
                        <TableCell>
                          {r.applicationId && r.title ? (
                            <Link href={`/applications/${r.applicationId}`} className="hover:underline">
                              {r.title} <span className="text-muted-foreground">· {r.company}</span>
                            </Link>
                          ) : (
                            <span className="text-muted-foreground">Deleted</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{HELP[r.help!]?.label ?? r.help}</TableCell>
                        <TableCell className="max-w-md truncate text-muted-foreground" title={r.note ?? undefined}>
                          {r.note}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

/** Attempts per day, the part that needed you stacked on top. */
function PerDay({ rows, days }: { rows: { day: string; attempts: number; helped: number }[]; days: number }) {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const series = Array.from({ length: days }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (days - 1 - i));
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return byDay.get(day) ?? { day, attempts: 0, helped: 0 };
  });
  const top = Math.max(1, ...series.map((d) => d.attempts));
  const label = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en", { month: "short", day: "numeric" });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Per day</CardTitle>
        <CardDescription>
          Last {days} days: <span className="text-primary">■</span> on its own, <span className="text-warning">■</span> needed you.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex h-40 items-end gap-0.5 border-b border-border">
          {series.map((d) => (
            <div key={d.day} className="group relative flex h-full flex-1 flex-col items-center justify-end">
              {d.helped > 0 && <div className="w-full max-w-6 rounded-t-[4px] bg-warning" style={{ height: `${(d.helped / top) * 100}%` }} />}
              {d.attempts - d.helped > 0 && (
                <div className={cn("w-full max-w-6 bg-primary", !d.helped && "rounded-t-[4px]")} style={{ height: `${((d.attempts - d.helped) / top) * 100}%` }} />
              )}
              <span
                role="tooltip"
                className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded-md bg-popover px-2 py-1 text-xs whitespace-nowrap text-popover-foreground shadow-md ring-1 ring-foreground/10 group-hover:block"
              >
                {label(d.day)}: {d.attempts} attempts, {d.helped} needed you
              </span>
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
          <span>{label(series[0]!.day)}</span>
          <span>Today</span>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * How far up the bot had to go per attempt, cheapest first: the share of attempts that
 * stopped at each level, and of those, how many still needed you.
 */
function Levels({ rows }: { rows: { level: string; attempts: number; helped: number }[] }) {
  const total = rows.reduce((n, r) => n + r.attempts, 0);
  if (!total) return null;
  const order = Object.keys(AUTOMATION_LEVEL);
  const sorted = [...rows].sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  return (
    <Card>
      <CardHeader>
        <CardTitle>How far it had to go</CardTitle>
        <CardDescription>
          The furthest the bot had to go on each attempt, cheapest first. Counted from when this was recorded; the dark part of a
          bar still needed you after it.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {sorted.map((r) => {
          const l = AUTOMATION_LEVEL[r.level] ?? { label: r.level, tone: "muted" as const, hint: "" };
          return (
            <div key={r.level} className="grid gap-1">
              <div className="flex items-baseline justify-between gap-4 text-sm">
                <span className={cn("w-fit rounded-md px-2 py-0.5 text-xs font-medium", TONE_CLASS[l.tone])}>{l.label}</span>
                <span className="tabular-nums text-muted-foreground">
                  {r.attempts} · {pct(r.attempts, total)} of attempts{r.helped ? ` · ${r.helped} still needed you` : ""}
                </span>
              </div>
              <div className="flex h-2 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary" style={{ width: `${((r.attempts - r.helped) / total) * 100}%` }} />
                <div className="h-full bg-warning" style={{ width: `${(r.helped / total) * 100}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">{l.hint}</p>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
