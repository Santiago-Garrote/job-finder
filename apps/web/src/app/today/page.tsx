import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EVENT_TYPE, TONE_CLASS } from "@/lib/application-status";
import { ago } from "@/lib/format";
import { CHANNEL_LABEL, STAGE, toView } from "@/lib/outreach";
import { loadToday, type PendingMessage } from "@/server/outreach-queries";
import { MessageCard } from "../campaigns/message-card";

export const metadata: Metadata = { title: "Today" };

export default function TodayPage() {
  return (
    <>
      <PageHeader title="Today" description="What needs you across every campaign and the job search: answers to approve first, then drafts, targets to check, and what goes out by itself next." />
      <Suspense fallback={<Loading />}>
        <Today />
      </Suspense>
    </>
  );
}

const targetHref = (p: PendingMessage) => `/campaigns/${p.campaignId}/targets/${p.m.targetId}`;

function Messages({ rows }: { rows: PendingMessage[] }) {
  return (
    <div className="grid gap-3">
      {rows.map((p) => (
        <MessageCard key={p.m.id} m={toView(p)} channels={p.channels} header={{ label: `${p.targetName} · ${p.campaignName}`, href: targetHref(p) }} />
      ))}
    </div>
  );
}

async function Today() {
  const t = await loadToday();
  const nothing = !t.replies.length && !t.drafts.length && !t.failed.length && !t.toVerify.length && !t.jobs.needYou;
  return (
    <div className="grid gap-4">
      {nothing && (
        <Card>
          <CardContent className="text-sm text-muted-foreground">
            Nothing needs you right now. {t.queued.length ? `${t.queued.length} message${t.queued.length === 1 ? "" : "s"} will go out by themselves.` : ""}{" "}
            <Link href="/campaigns" className="underline">
              Campaigns
            </Link>
          </CardContent>
        </Card>
      )}

      {t.replies.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Answers waiting for you ({t.replies.length})</CardTitle>
            <CardDescription>Someone wrote back and the answer couldn&apos;t go by itself. Each says why.</CardDescription>
          </CardHeader>
          <CardContent>
            <Messages rows={t.replies} />
          </CardContent>
        </Card>
      )}

      {t.stageChanges.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Moved this week</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm">
              {t.stageChanges.map(({ e, targetName, campaignName }) => {
                const to = e.note?.split(" → ")[1] ?? "";
                const s = STAGE[to];
                return (
                  <li key={e.id} className="flex flex-wrap items-center gap-2">
                    <Link href={`/campaigns/${e.campaignId}/targets/${e.targetId}`} className="font-medium hover:underline">
                      {targetName}
                    </Link>
                    <span className="text-muted-foreground">{campaignName}</span>
                    {s && <Badge className={TONE_CLASS[s.tone]}>{s.label}</Badge>}
                    <span className="ml-auto text-xs text-muted-foreground">{ago(e.at)}</span>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      {t.drafts.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Drafts ({t.drafts.length})</CardTitle>
            <CardDescription>Approve them to send, or, on channels you send yourself, copy, send and mark them sent.</CardDescription>
          </CardHeader>
          <CardContent>
            <Messages rows={t.drafts} />
          </CardContent>
        </Card>
      )}

      {t.failed.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Didn&apos;t go out ({t.failed.length})</CardTitle>
          </CardHeader>
          <CardContent>
            <Messages rows={t.failed} />
          </CardContent>
        </Card>
      )}

      {t.toVerify.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Targets to check</CardTitle>
            <CardDescription>Gathered data stays unverified until you look. Nothing is written to them before that.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm">
              {t.toVerify.map((v) => (
                <li key={v.id} className="flex gap-2">
                  <Link href={`/campaigns/${v.campaignId}/targets/${v.id}`} className="font-medium hover:underline">
                    {v.name}
                  </Link>
                  <span className="text-muted-foreground">{v.campaignName}</span>
                  {v.fit !== null && <span className="ml-auto text-xs tabular-nums text-muted-foreground">fit {v.fit}</span>}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Job search</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm">
          <p>
            {t.jobs.needYou ? (
              <Link href="/applications?tab=send" className="font-medium underline">
                {t.jobs.needYou} application{t.jobs.needYou === 1 ? "" : "s"} need{t.jobs.needYou === 1 ? "s" : ""} you
              </Link>
            ) : (
              <span className="text-muted-foreground">No application needs you.</span>
            )}
          </p>
          {t.jobs.replies.map((r) => {
            const ev = EVENT_TYPE[r.type];
            return (
              <Link key={r.id} href={`/applications/${r.applicationId}`} className="flex flex-wrap items-center gap-2 hover:underline">
                <span className="font-medium">{r.company}</span>
                <span className="text-muted-foreground">{r.title}</span>
                {ev && <Badge className={TONE_CLASS[ev.tone]}>{ev.label}</Badge>}
                <span className="ml-auto text-xs text-muted-foreground">{ago(r.at)}</span>
              </Link>
            );
          })}
        </CardContent>
      </Card>

      {t.queued.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Going out by themselves ({t.queued.length})</CardTitle>
            <CardDescription>Within each campaign&apos;s hours, caps and gaps.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm">
              {t.queued.map((q) => (
                <li key={q.m.id} className="flex flex-wrap gap-2">
                  <Link href={targetHref(q)} className="font-medium hover:underline">
                    {q.targetName}
                  </Link>
                  <span className="text-muted-foreground">
                    {CHANNEL_LABEL[q.m.channel]} · {q.m.kind === "first" ? "first message" : q.m.kind === "followup" ? `follow-up ${q.m.step}` : "answer"}
                  </span>
                  <span className="ml-auto text-xs text-muted-foreground">{q.m.sendAfter ? q.m.sendAfter.toLocaleString() : "next slot"}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
