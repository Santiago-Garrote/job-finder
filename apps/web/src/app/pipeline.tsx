import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TONE_CLASS } from "@/lib/application-status";
import { cn } from "@/lib/utils";
import type { loadPipeline } from "@/server/queries";

type Pipeline = Awaited<ReturnType<typeof loadPipeline>>;

interface Step {
  name: string;
  /** What the worker does there, by itself. */
  does: string;
  count: number | null;
  /** Shown instead of the count. */
  value?: string;
  /** This step waits for you while the count is above zero. */
  yours?: boolean;
  /** The step can't run right now, and why. */
  blocked?: string;
  href?: string;
}

/** The path from search to reply, one row per step, with what's waiting at each. */
export function PipelineCard({ p }: { p: Pipeline }) {
  const off = !p.settings.enabled ? "Auto-apply is off in Settings" : undefined;
  const cap = p.settings.dailyCap.linkedin ?? 15;
  const otherCap = p.settings.dailyCap.other ?? 30;
  const nextSearch = p.nextSearch && p.nextSearch > new Date() ? until(p.nextSearch) : "now";
  const steps: Step[] = [
    { name: "Search", does: "Runs each saved search on its interval; that's when the next one is", count: null, value: nextSearch, href: "/searches" },
    { name: "Read postings", does: "Fetches each description and checks Easy Apply vs company site, one every 1–2 min", count: p.toFetch, href: "/jobs?tab=unfetched" },
    { name: "Score", does: "Extracts requirements and scores them against your profile", count: p.toScore, href: "/jobs" },
    { name: "New matches", does: "Matches at or above the search's minimum, not queued yet; they join the queue within half an hour", count: p.toQueue, blocked: off },
    {
      name: "Queued to apply",
      does: `Waiting their turn, best match first. Tailors the CV and applies a few minutes apart: two lanes side by side: LinkedIn ${cap ? `up to ${cap}/day` : "with no daily limit"} (${p.today} today), company sites and email ${otherCap ? `up to ${otherCap}/day` : "with no daily limit"} (${p.todayOther} today)${p.settings.dryRun ? "; dry run: nothing is sent" : ""}`,
      count: p.queued,
      blocked: off,
      href: "/applications?tab=send",
    },
    { name: "Retry", does: "Failed ones run again after a pause, up to 3 times; dry runs again once dry run is off", count: p.retrying },
    {
      name: "Needs you",
      does: `Questions with no answer in your profile (${p.questions}), captchas, sites that need an account; answering questions restarts them`,
      count: p.needsYou,
      yours: true,
      href: "/applications?tab=send",
    },
    { name: "Replies", does: "Reads replies from your inbox as they arrive; no reply in 30 days is marked so", count: p.waitingReply, href: "/applications?tab=waiting" },
    { name: "Emails to sort", does: "Replies it couldn't match to an application", count: p.toSort, yours: true, href: "/applications?tab=talking" },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Pipeline</CardTitle>
        <CardDescription>Every step runs by itself as soon as it can; the number is what&apos;s waiting there now.</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="grid gap-px overflow-hidden rounded-lg bg-border sm:grid-cols-3 lg:grid-cols-9">
          {steps.map((s, i) => {
            const waitsForYou = s.yours && !!s.count;
            const body = (
              <>
                <span className="text-xs text-muted-foreground">
                  {i + 1}. {s.name}
                </span>
                <p className="text-2xl font-semibold tabular-nums">{s.value ?? s.count}</p>
                <p className="text-xs text-muted-foreground">{s.does}</p>
                {(s.blocked || waitsForYou) && (
                  <span className={cn("mt-1 w-fit rounded px-1.5 py-0.5 text-[11px]", TONE_CLASS.warning)}>{s.blocked ?? "Waiting for you"}</span>
                )}
              </>
            );
            return (
              <li key={s.name} className="bg-card">
                {s.href ? (
                  <Link href={s.href} className="flex h-full flex-col gap-1 p-3 hover:bg-muted/50">
                    {body}
                  </Link>
                ) : (
                  <div className="flex h-full flex-col gap-1 p-3">{body}</div>
                )}
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}

function until(date: Date) {
  const mins = Math.max(1, Math.round((date.getTime() - Date.now()) / 60_000));
  return mins < 60 ? `${mins}m` : `${Math.round(mins / 60)}h`;
}
