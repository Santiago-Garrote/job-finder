"use client";

import type { CampaignChannels } from "@jf/db";
import { Ban, Check, Loader2, Pencil, Send } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { TONE_CLASS } from "@/lib/application-status";
import { ago } from "@/lib/format";
import { CHANNEL_LABEL, MESSAGE_STATUS, REPLY_CLASS, type MessageView } from "@/lib/outreach";
import { cn } from "@/lib/utils";
import { approveMessage, cancelMessage, markMessageSent, saveDraft } from "@/server/outreach-actions";


const KIND = (m: MessageView) => (m.direction === "in" ? "Their reply" : m.kind === "first" ? "First message" : m.kind === "followup" ? `Follow-up ${m.step}` : "Your answer");

/**
 * One message in a thread. A draft can be edited (checked again on save), approved (or, on a
 * channel you send yourself, copied and marked sent) or cancelled.
 */
export function MessageCard({
  m,
  channels,
  header,
}: {
  m: MessageView;
  channels: CampaignChannels;
  /** Shown above it on the Today page: whose it is, with a link. */
  header?: { label: string; href: string };
}) {
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(m.subject ?? "");
  const [body, setBody] = useState(m.body);
  const [pending, start] = useTransition();
  const status = MESSAGE_STATUS[m.status] ?? { label: m.status, tone: "muted" as const };
  const cls = m.replyClass ? REPLY_CLASS[m.replyClass] : null;
  const youSend = channels[m.channel as keyof CampaignChannels]?.mode === "draft" || !channels[m.channel as keyof CampaignChannels];
  const editable = m.status === "draft" || m.status === "failed";

  const run = (fn: () => Promise<unknown>, done?: string) =>
    start(async () => {
      const r = (await fn()) as { ok?: boolean; error?: string } | undefined;
      if (r && r.ok === false) toast.error(r.error);
      else if (done) toast.success(done);
    });

  return (
    <div className={cn("grid gap-2 rounded-lg border p-3 text-sm", m.direction === "in" && "bg-muted/40")}>
      {header && (
        <Link href={header.href} className="font-medium hover:underline">
          {header.label}
        </Link>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{KIND(m)}</span>
        <span>{CHANNEL_LABEL[m.channel] ?? m.channel}</span>
        {m.direction === "out" && m.to && <span>to {m.to}</span>}
        {m.direction === "in" && m.fromAddress && <span>from {m.fromAddress}</span>}
        <Badge className={TONE_CLASS[status.tone]}>{status.label}</Badge>
        {cls && <Badge className={TONE_CLASS[cls.tone]}>{cls.label}</Badge>}
        {m.approvedBy === "auto" && <span>auto</span>}
        <span className="ml-auto">{m.status === "approved" && m.sendAfter && m.sendAfter > new Date() ? `goes after ${m.sendAfter.toLocaleString()}` : ago(m.at)}</span>
      </div>
      {m.objection && <p className="text-xs">Objection: {m.objection}</p>}
      {editing ? (
        <div className="grid gap-2">
          {m.channel === "email" && m.kind !== "reply" && <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" />}
          <Textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
        </div>
      ) : (
        <>
          {m.subject && <p className="font-medium">{m.subject}</p>}
          <p className="whitespace-pre-wrap">{m.body}</p>
        </>
      )}
      {m.issues.length > 0 && editable && (
        <ul className="grid gap-0.5 rounded-md bg-warning/10 p-2 text-xs text-warning">
          {m.issues.map((i, n) => (
            <li key={n}>{i.detail}</li>
          ))}
        </ul>
      )}
      {m.error && m.status !== "cancelled" && <p className="text-xs text-muted-foreground">{m.error}</p>}
      {editable && (
        <div className="flex flex-wrap gap-2">
          {editing ? (
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const r = await saveDraft(m.id, { subject, body });
                  if (r.ok) {
                    setEditing(false);
                    if (r.issues) toast.warning(`Saved, with ${r.issues} problem${r.issues === 1 ? "" : "s"} to look at.`);
                  }
                  return r;
                })
              }
            >
              {pending ? <Loader2 className="animate-spin" /> : <Check />} Save
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          )}
          {!editing &&
            (youSend ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => navigator.clipboard.writeText(m.body).then(() => toast.success("Copied"))}
                >
                  Copy
                </Button>
                <Button size="sm" disabled={pending} onClick={() => run(() => markMessageSent(m.id), "Marked sent")}>
                  <Check /> I sent it
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                disabled={pending}
                onClick={() => {
                  if (m.issues.length && !confirm(`The check found ${m.issues.length} problem${m.issues.length === 1 ? "" : "s"} in it. Send it anyway?`)) return;
                  run(() => approveMessage(m.id), "Approved: it goes within the campaign's hours");
                }}
              >
                <Send /> Approve
              </Button>
            ))}
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => cancelMessage(m.id))}>
            <Ban /> Cancel
          </Button>
        </div>
      )}
    </div>
  );
}
