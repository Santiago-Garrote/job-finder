"use client";

import { ExternalLink, Loader2, Mail, Plus, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EVENT_TYPE, TONE_CLASS } from "@/lib/application-status";
import { gmailLink } from "@/lib/gmail";
import { cn } from "@/lib/utils";
import { addManualEvent, deleteEvent } from "@/server/event-actions";

export interface TimelineEvent {
  id: string;
  type: string;
  note: string | null;
  at: Date;
  source: "email" | "manual" | "system";
  fromName: string | null;
  fromAddress: string | null;
  excerpt: string | null;
  /** The email's Message-ID, to open it in Gmail. */
  messageId: string | null;
}

const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

/** What happened after applying: replies captured from your inbox, and anything you add. */
export function Timeline({
  applicationId,
  appliedAt,
  events,
  gmailAccount,
  sentEmail,
}: {
  applicationId: string;
  appliedAt: Date | null;
  events: TimelineEvent[];
  /** The inbox the replies come from (GMAIL_USER), so the link opens the right account. */
  gmailAccount: string | null;
  /** Applied by email: the one sent, to open in Gmail too. */
  sentEmail?: { messageId: string; to: string } | null;
}) {
  const [type, setType] = useState("interview");
  const [note, setNote] = useState("");
  const [at, setAt] = useState("");
  const [pending, start] = useTransition();
  const add = () =>
    start(async () => {
      const res = await addManualEvent({ applicationId, type, note, at });
      if (!res.ok) return void toast.error(res.error);
      setNote("");
      setAt("");
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Timeline</CardTitle>
        <CardDescription>
          Replies are added from your inbox as they arrive (matched by company and job). Add anything else that happened, like a
          call or an interview date.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ol className="grid gap-3 border-l pl-4">
          {appliedAt && (
            <li className="relative text-sm">
              <span className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-success" />
              <span className="font-medium">Applied</span>
              <span className="text-muted-foreground"> · {appliedAt.toLocaleString()}</span>
              {sentEmail && (
                <>
                  <span className="text-muted-foreground"> · by email to {sentEmail.to} · </span>
                  <a
                    href={gmailLink(sentEmail.messageId, gmailAccount)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                  >
                    Open in Gmail <ExternalLink className="size-3" />
                  </a>
                </>
              )}
            </li>
          )}
          {events.map((e) => {
            const t = EVENT_TYPE[e.type] ?? { label: e.type, tone: "muted" as const };
            return (
              <li key={e.id} className="relative grid gap-1 text-sm">
                <span className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-border" />
                <div className="flex flex-wrap items-center gap-2">
                  <span className={cn("rounded-md px-2 py-0.5 text-xs font-medium", TONE_CLASS[t.tone])}>{t.label}</span>
                  <span className="text-muted-foreground">{e.at.toLocaleString()}</span>
                  {e.source === "email" && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Mail className="size-3" /> {e.fromName || e.fromAddress}
                    </span>
                  )}
                  {e.messageId && (
                    <a
                      href={gmailLink(e.messageId, gmailAccount)}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline"
                    >
                      Open in Gmail <ExternalLink className="size-3" />
                    </a>
                  )}
                  {e.source === "system" && <span className="text-xs text-muted-foreground">automatic</span>}
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="ml-auto"
                    aria-label="Delete event"
                    onClick={() => start(() => deleteEvent(e.id))}
                  >
                    <Trash2 />
                  </Button>
                </div>
                {e.note && <p className={e.source === "email" ? "font-medium" : ""}>{e.note}</p>}
                {e.excerpt && <p className="line-clamp-3 text-xs text-muted-foreground">{e.excerpt}</p>}
              </li>
            );
          })}
          {!events.length && <li className="text-sm text-muted-foreground">No replies yet.</li>}
        </ol>

        <div className="grid gap-3 rounded-lg border border-dashed p-3 sm:grid-cols-[10rem_1fr_13rem_auto] sm:items-end">
          <div className="grid gap-1.5">
            <Label htmlFor="event-type">What happened</Label>
            <select id="event-type" className={selectClass} value={type} onChange={(e) => setType(e.target.value)}>
              {Object.entries(EVENT_TYPE).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="event-note">Note</Label>
            <Input id="event-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Call with the recruiter" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="event-at">When</Label>
            <Input id="event-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
          </div>
          <Button size="sm" disabled={pending} onClick={add}>
            {pending ? <Loader2 className="animate-spin" /> : <Plus />} Add
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
