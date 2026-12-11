import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TONE_CLASS } from "@/lib/application-status";
import { ago } from "@/lib/format";
import { CHANNEL_LABEL, KIND_LABEL, REPLY_CLASS, STAGE, toView } from "@/lib/outreach";
import { cn } from "@/lib/utils";
import { ChartColumn, CircleCheck, Clock, MessagesSquare, Send, Settings2, UserPlus } from "lucide-react";
import { SectionRail, type RailGroup, type RailItem } from "@/components/section-rail";
import { loadCampaign, loadCampaignPending, type CampaignTargetRow } from "@/server/outreach-queries";
import { MessageCard } from "../message-card";
import { CampaignForm } from "./campaign-form";
import { FindTargets } from "./find-targets";
import { CampaignStats } from "./stats";
import { AddTarget, ImportTargets } from "./targets-input";

export const metadata: Metadata = { title: "Campaign" };

/** The campaign's sections, in the order its steps go (see PLAN-outreach.md). */
const TABS = ["results", "setup", "find", "send", "waiting", "talking", "closed"] as const;
type Tab = (typeof TABS)[number];

const TAB: Record<Tab, { label: string; hint: string }> = {
  results: { label: "Results", hint: "How it's going: funnel, channels, which message gets answers, objections." },
  setup: { label: "Setup", hint: "What you offer, who it's for, what messages may claim, channels and follow-ups." },
  find: { label: "Find", hint: "Search the web for new targets, or add and paste your own. What's found waits here, unverified, until you check it: open one, check it, and mark it verified." },
  send: { label: "To send", hint: "Messages written for these targets that haven't gone yet: approve them, or send them yourself and mark them sent." },
  waiting: { label: "Waiting", hint: "Contacted, no answer yet. Follow-ups come by themselves on the campaign's schedule." },
  talking: { label: "Chats", hint: "They answered and it's still open: interested, asking something, or a meeting." },
  closed: { label: "Closed", hint: "Won or lost. Nothing more is sent to someone who said no." },
};

export default function CampaignPage({ params, searchParams }: PageProps<"/campaigns/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      <Campaign params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Campaign({ params, searchParams }: Pick<PageProps<"/campaigns/[id]">, "params" | "searchParams">) {
  const [{ id }, { tab: raw }] = await Promise.all([params, searchParams]);
  const tab: Tab = TABS.includes(raw as Tab) ? (raw as Tab) : "results";
  const data = await loadCampaign(id);
  if (!data) notFound();
  const { campaign: c, targets } = data;
  // Find holds the targets still to check (their step is "verify").
  const stepOf = (t: Tab) => (t === "find" ? "verify" : t);
  const count = (t: Tab) => targets.filter((r) => r.step === stepOf(t)).length;
  const rows = targets.filter((r) => r.step === stepOf(tab));
  const href = (t: Tab) => `/campaigns/${c.id}${t === "results" ? "" : `?tab=${t}`}`;
  const item = (key: Tab, icon: React.ReactNode, counted = true, urgent = false): RailItem => ({ key, label: TAB[key].label, href: href(key), icon, count: counted ? count(key) : undefined, urgent });
  const groups: RailGroup[] = [
    { label: "Setup", items: [item("setup", <Settings2 />, false), item("find", <UserPlus />, true, true)] },
    { label: "Pipeline", items: [item("send", <Send />, true, true), item("waiting", <Clock />), item("talking", <MessagesSquare />, true, true), item("closed", <CircleCheck />)] },
    { label: "Learn", items: [item("results", <ChartColumn />, false)] },
  ];

  return (
    <>
      <SectionRail groups={groups} active={tab}>
        <PageHeader
          title={c.name}
          description={
            <>
              {KIND_LABEL[c.kind]}
              {c.paused ? " · paused" : ""}
              {c.dryRun ? " · dry run: nothing is sent" : ""}
            </>
          }
        />
        {tab === "results" && (
          <Suspense fallback={<Loading label="Working out the numbers…" />}>
            <CampaignStats id={c.id} />
          </Suspense>
        )}
        {tab === "setup" && <CampaignForm campaign={c} />}
        {tab === "send" && (
          <Suspense fallback={<Loading />}>
            <ToSend campaignId={c.id} rows={rows} />
          </Suspense>
        )}
        {tab !== "results" && tab !== "setup" && tab !== "send" && (
          <Card>
            <CardHeader>
              <CardTitle>
                {TAB[tab].label} ({rows.length})
              </CardTitle>
              <CardDescription>{TAB[tab].hint}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              {tab === "find" && <FindTargets campaignId={c.id} />}
              {tab === "find" && (
                <div className="flex flex-wrap gap-2">
                  <AddTarget campaignId={c.id} />
                  <ImportTargets campaignId={c.id} />
                </div>
              )}
              {rows.length === 0 ? <p className="text-sm text-muted-foreground">{tab === "find" ? "Nothing to check." : "Nobody here."}</p> : <TargetTable tab={tab} rows={rows} campaignId={c.id} />}
            </CardContent>
          </Card>
        )}
      </SectionRail>
    </>
  );
}

/** Drafts and queued messages first, then verified targets whose first message is still to be written. */
async function ToSend({ campaignId, rows }: { campaignId: string; rows: CampaignTargetRow[] }) {
  const pending = await loadCampaignPending(campaignId);
  const unwritten = rows.filter((r) => r.pending === 0);
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>To send ({pending.length})</CardTitle>
          <CardDescription>{TAB.send.hint}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {pending.length === 0 && <p className="text-sm text-muted-foreground">Nothing waiting.</p>}
          {pending.map((p) => (
            <MessageCard key={p.m.id} m={toView(p)} channels={p.channels} header={{ label: p.targetName, href: `/campaigns/${campaignId}/targets/${p.m.targetId}` }} />
          ))}
        </CardContent>
      </Card>
      {unwritten.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>First message still to write ({unwritten.length})</CardTitle>
            <CardDescription>Verified, nothing written yet. The worker writes a few each minute; open one to write it now.</CardDescription>
          </CardHeader>
          <CardContent>
            <TargetTable tab="send" rows={unwritten} campaignId={campaignId} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

const when = (d: Date | null) => (d ? d.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" }) : "");

/** The targets of one step, with the columns that step is about. */
function TargetTable({ tab, rows, campaignId }: { tab: Tab; rows: CampaignTargetRow[]; campaignId: string }) {
  const now = Date.now();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Target</TableHead>
          <TableHead className="w-28">Stage</TableHead>
          {tab === "waiting" && (
            <>
              <TableHead className="hidden sm:table-cell">Last sent</TableHead>
              <TableHead className="hidden text-right sm:table-cell">Follow-ups</TableHead>
              <TableHead>Next follow-up</TableHead>
            </>
          )}
          {(tab === "talking" || tab === "closed") && <TableHead>{tab === "closed" ? "Why" : "Last from them"}</TableHead>}
          {(tab === "find" || tab === "send") && <TableHead className="hidden md:table-cell">Next</TableHead>}
          <TableHead className="hidden w-16 text-right sm:table-cell">Fit</TableHead>
          <TableHead className="hidden w-24 sm:table-cell">Last</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => {
          const { t } = r;
          const s = STAGE[t.stage]!;
          const cls = r.lastIn?.cls ? REPLY_CLASS[r.lastIn.cls] : null;
          return (
            <TableRow key={t.id}>
              <TableCell>
                <Link href={`/campaigns/${campaignId}/targets/${t.id}`} className="font-medium hover:underline">
                  {t.name}
                </Link>
                <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                  {t.website && <span>{t.website.replace(/^https?:\/\//, "")}</span>}
                  {!t.verifiedAt && <Badge className={TONE_CLASS.warning}>unverified</Badge>}
                  {r.contacts === 0 && <Badge className={TONE_CLASS.destructive}>no contact</Badge>}
                  {r.unverified > 0 && t.verifiedAt && <Badge className={TONE_CLASS.muted}>{r.unverified} unverified contact{r.unverified === 1 ? "" : "s"}</Badge>}
                  {t.doNotContact && <Badge className={TONE_CLASS.destructive}>do not contact</Badge>}
                  {r.replyWaiting > 0 && <Badge className={TONE_CLASS.warning}>answer waiting</Badge>}
                </div>
              </TableCell>
              <TableCell>
                <Badge className={TONE_CLASS[s.tone]}>{s.label}</Badge>
              </TableCell>
              {tab === "waiting" && (
                <>
                  <TableCell className="hidden text-xs sm:table-cell">
                    {when(r.lastSentAt)} {r.lastSentChannel && <span className="text-muted-foreground">{CHANNEL_LABEL[r.lastSentChannel]}</span>}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{r.followUps}</TableCell>
                  <TableCell className="text-xs">
                    {r.nextFollowUp ? (
                      r.nextFollowUp.getTime() <= now ? (
                        <span className="text-warning">due now</span>
                      ) : (
                        when(r.nextFollowUp)
                      )
                    ) : (
                      <span className="text-muted-foreground">all sent, no answer</span>
                    )}
                  </TableCell>
                </>
              )}
              {(tab === "talking" || tab === "closed") && (
                <TableCell className="max-w-md text-xs whitespace-normal">
                  {tab === "closed" ? (
                    <span className="text-muted-foreground">{r.objection ?? (t.stage === "won" ? "" : cls?.label ?? "")}</span>
                  ) : r.lastIn ? (
                    <span className="grid gap-0.5">
                      <span className="flex gap-2">
                        {cls && <Badge className={TONE_CLASS[cls.tone]}>{cls.label}</Badge>}
                        <span className="text-muted-foreground">{ago(new Date(r.lastIn.at))}</span>
                      </span>
                      <span className="line-clamp-2">{r.lastIn.body}</span>
                    </span>
                  ) : null}
                </TableCell>
              )}
              {(tab === "find" || tab === "send") && <TableCell className="hidden text-xs text-muted-foreground md:table-cell">{t.nextAction ?? ""}</TableCell>}
              <TableCell className="hidden text-right tabular-nums sm:table-cell">{t.fit ?? ""}</TableCell>
              <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{r.lastAt ? ago(r.lastAt) : ""}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
