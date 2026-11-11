"use client";

import { Check, Mail, X } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EVENT_TYPE } from "@/lib/application-status";
import { assignMail, ignoreMail } from "@/server/event-actions";

export interface UnmatchedMail {
  id: string;
  fromName: string | null;
  fromAddress: string;
  subject: string;
  excerpt: string;
  receivedAt: Date;
  kind: string;
}

const selectClass =
  "h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

type AppChoice = { id: string; company: string; title: string; unconfirmed: boolean };

function MailRow({ mail, apps }: { mail: UnmatchedMail; apps: AppChoice[] }) {
  const [applicationId, setApplicationId] = useState("");
  const [kind, setKind] = useState(mail.kind in EVENT_TYPE ? mail.kind : "response");
  const [pending, start] = useTransition();
  return (
    <div className="grid gap-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Mail className="size-3" /> {mail.fromName || mail.fromAddress} · {mail.receivedAt.toLocaleString()}
      </div>
      <p className="font-medium">{mail.subject}</p>
      {mail.excerpt && <p className="line-clamp-2 text-xs text-muted-foreground">{mail.excerpt}</p>}
      <div className="flex flex-wrap gap-2">
        <select aria-label="Application" className={`${selectClass} max-w-xs`} value={applicationId} onChange={(e) => setApplicationId(e.target.value)}>
          <option value="">Which application?</option>
          {apps.map((a) => (
            <option key={a.id} value={a.id}>
              {a.company} · {a.title}
              {a.unconfirmed ? " (not confirmed: marks it sent)" : ""}
            </option>
          ))}
        </select>
        <select aria-label="What it says" className={selectClass} value={kind} onChange={(e) => setKind(e.target.value)}>
          {Object.entries(EVENT_TYPE).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <Button size="sm" disabled={pending || !applicationId} onClick={() => start(() => assignMail({ mailId: mail.id, applicationId, kind }))}>
          <Check /> Save
        </Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => start(() => ignoreMail(mail.id))}>
          <X /> Not about an application
        </Button>
      </div>
    </div>
  );
}

/** Job emails the inbox watcher couldn't place on an application. */
export function UnmatchedMailCard({ mails, apps }: { mails: UnmatchedMail[]; apps: AppChoice[] }) {
  if (!mails.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Emails to sort ({mails.length})</CardTitle>
        <CardDescription>
          Replies that look like they&apos;re about an application but don&apos;t clearly name which. Pick it, and it goes on that
          application&apos;s timeline. Applications whose submit the site never confirmed are listed first; picking one marks it
          sent.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {mails.map((m) => (
          <MailRow key={m.id} mail={m} apps={apps} />
        ))}
      </CardContent>
    </Card>
  );
}
