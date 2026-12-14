import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TONE_CLASS } from "@/lib/application-status";
import { STAGE, toView } from "@/lib/outreach";
import { loadTarget } from "@/server/outreach-queries";
import { MessageCard } from "../../../message-card";
import { ClearNext, Contacts, LogReply, Materials, StageControls, TargetForm, WriteFirst } from "./panels";

export const metadata: Metadata = { title: "Target" };

export default function TargetPage({ params }: PageProps<"/campaigns/[id]/targets/[targetId]">) {
  return (
    <Suspense fallback={<Loading />}>
      <Target params={params} />
    </Suspense>
  );
}

async function Target({ params }: { params: PageProps<"/campaigns/[id]/targets/[targetId]">["params"] }) {
  const { targetId } = await params;
  const data = await loadTarget(targetId);
  if (!data) notFound();
  const { target: t, campaign: c, contacts, materials, messages, events } = data;
  const s = STAGE[t.stage]!;
  const hasFirst = messages.some((m) => m.m.direction === "out" && m.m.kind === "first" && m.m.status !== "cancelled");
  return (
    <>
      <PageHeader
        title={t.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Link href={`/campaigns/${c.id}`} className="hover:underline">
              {c.name}
            </Link>
            <Badge className={TONE_CLASS[s.tone]}>{s.label}</Badge>
            {!t.verifiedAt && <Badge className={TONE_CLASS.warning}>unverified</Badge>}
            {t.doNotContact && <Badge className={TONE_CLASS.destructive}>do not contact</Badge>}
            {t.nextAction && (
              <span className="flex items-center gap-1">
                Next: {t.nextAction} <ClearNext id={t.id} />
              </span>
            )}
          </span>
        }
        actions={<StageControls id={t.id} stage={t.stage} doNotContact={t.doNotContact} />}
      />
      <div className="grid gap-4 lg:grid-cols-[1fr_24rem]">
        <div className="grid content-start gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Conversation</CardTitle>
              <CardDescription>Every channel in one thread. Drafts wait here and on the dashboard.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {messages.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet.</p>}
              {messages.map((m) => (
                <MessageCard key={m.m.id} m={toView(m)} channels={c.channels} />
              ))}
              <div className="flex flex-wrap gap-2">
                {!hasFirst && t.stage === "new" && !t.doNotContact && <WriteFirst id={t.id} verified={!!t.verifiedAt} />}
                <LogReply targetId={t.id} />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>What happened</CardTitle>
              <CardDescription>Raw events. &quot;Not read&quot; means unknown, not ignored.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="grid gap-1 text-xs">
                {events.map((e) => (
                  <li key={e.id} className="flex flex-wrap gap-2">
                    <span className="w-32 shrink-0 tabular-nums text-muted-foreground">{e.at.toLocaleString()}</span>
                    <span className="font-medium">{e.type}</span>
                    {e.human === false && <span className="text-muted-foreground">(automated)</span>}
                    <span className="text-muted-foreground">{e.note}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
        <div className="grid content-start gap-4">
          <TargetForm target={t} />
          <Contacts targetId={t.id} contacts={contacts} />
          <Materials targetId={t.id} materials={materials} />
        </div>
      </div>
    </>
  );
}
