import { SYSTEM_LABEL, type ApplySystem } from "@jf/apply";
import type { Bid, Handoff, SentEmail } from "@jf/db";
import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { APPLICATION_STATUS, TONE_CLASS } from "@/lib/application-status";
import { gmailLink } from "@/lib/gmail";
import { cn } from "@/lib/utils";
import { LevelTag } from "@/components/level-tag";
import { PendingQuestions } from "@/components/pending-questions";
import { loadApplication, loadPendingQuestions, loadTimeline } from "@/server/queries";
import { ApplicationActions } from "./application-actions";
import { Timeline } from "./timeline";

export default function ApplicationPage({ params }: PageProps<"/applications/[id]">) {
  return (
    <>
      <Suspense fallback={<Loading />}>
        <ApplicationDetail params={params} />
      </Suspense>
    </>
  );
}

const HANDOFF_TITLE: Record<Handoff["kind"], string> = {
  captcha: "Your turn: a captcha",
  account: "Your turn: sign in once",
  questions: "Your turn: questions only you can answer",
  finish: "Your turn: finish it on the site",
  manual: "Apply yourself",
  confirm: "Did it go through?",
};

const HANDOFF_HELP: Record<Exclude<Handoff["kind"], "questions">, string> = {
  captcha: "A window opens with everything filled in. Solve the captcha and submit; it notices the confirmation and marks it sent.",
  account:
    "A window opens on the site's sign-in page. Sign in (or sign up) and close the window: the session is kept, and this application runs again by itself, signed in.",
  finish: "A window opens with the form filled in as far as the bot got. Finish the rest and submit; it notices the confirmation and marks it sent.",
  manual: "A window opens on the page. If you apply there, it notices the confirmation and marks it sent; or use “I applied myself”.",
  confirm:
    "Submit was pressed, but the page never showed a confirmation. If the company's email arrives it's marked sent by itself; if you can tell sooner (their email, or your account on their site), say so here. Run it again only if it really wasn't sent, or they'll get it twice.",
};

const SOURCE_LABEL: Record<string, string> = {
  prefilled: "LinkedIn had it",
  contact: "Your profile",
  screening: "Saved answer",
  ai: "AI, from your profile",
  cv: "Tailored CV",
};

async function ApplicationDetail({ params }: { params: PageProps<"/applications/[id]">["params"] }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const row = await loadApplication(id);
  if (!row) notFound();
  const { app, job } = row;
  const timeline = app.status === "submitted" ? await loadTimeline(app.id) : [];
  const s = APPLICATION_STATUS[app.status]!;
  const shots = app.artifacts?.screenshots ?? [];
  const answers = app.answers ?? [];
  const questions = app.missing?.length ? await loadPendingQuestions(app.missing) : [];

  return (
    <>
      <PageHeader
        title={`${job.title} · ${job.company}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className={cn("rounded-md px-2 py-0.5 text-xs font-medium", TONE_CLASS[s.tone])}>{s.label}</span>
            <LevelTag level={app.level} status={app.status} />
            <span>
              {app.attempts} attempt{app.attempts === 1 ? "" : "s"}
              {app.lastAttemptAt && ` · last ${app.lastAttemptAt.toLocaleString()}`}
            </span>
          </span>
        }
        actions={
          <>
            <Link href={`/jobs/${job.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Job
            </Link>
            <Link href={`/activity?application=${app.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Activity
            </Link>
            <a href={job.url} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline", size: "sm" })}>
              <ExternalLink /> Posting
            </a>
            {job.applyUrl && (
              <a href={job.applyUrl} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline", size: "sm" })}>
                <ExternalLink /> {job.applySystem ? (SYSTEM_LABEL[job.applySystem as ApplySystem] ?? "Company site") : "Company site"}
              </a>
            )}
          </>
        }
      />
      <div className="grid gap-6">
        {app.error && (
          <Card className="border-warning/40">
            <CardHeader>
              <CardTitle>{app.handoff ? HANDOFF_TITLE[app.handoff.kind] : "What stopped it"}</CardTitle>
              <CardDescription className="whitespace-pre-wrap text-foreground">{app.error}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              {/no truthful answer/i.test(app.error) && !questions.length && (
                <p className="text-muted-foreground">
                  Add the answer under{" "}
                  <Link href="/profile" className="text-primary underline-offset-4 hover:underline">
                    Profile → Screening answers
                  </Link>
                  , then press Run again.
                </p>
              )}
              {app.handoff && app.handoff.kind !== "questions" && <p className="text-muted-foreground">{HANDOFF_HELP[app.handoff.kind]}</p>}
              <ApplicationActions id={app.id} status={app.status} handoff={app.handoff} screenUrl={process.env.HANDOFF_SCREEN_URL ?? null} />
            </CardContent>
          </Card>
        )}
        {!app.error && <ApplicationActions id={app.id} status={app.status} />}
        <PendingQuestions questions={questions} title="Answer these to continue" current={app.id} />
        {app.bid && <BidCard bid={app.bid} status={app.status} />}
        {app.email && <EmailCard email={app.email} gmailAccount={process.env.GMAIL_USER ?? null} />}

        {app.status === "submitted" && (
          <Timeline
            applicationId={app.id}
            appliedAt={app.submittedAt}
            events={timeline}
            gmailAccount={process.env.GMAIL_USER ?? null}
            sentEmail={app.email?.messageId ? { messageId: app.email.messageId, to: app.email.to } : null}
          />
        )}

        {!app.bid && !app.email && (
          <Card>
            <CardHeader>
              <CardTitle>Answers ({answers.length})</CardTitle>
              <CardDescription>
                {app.status === "dry_run" ? "What would have been sent. " : ""}Where each answer came from, so you can spot anything wrong
                before it reaches an employer.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {answers.length === 0 ? (
                <p className="text-sm text-muted-foreground">No fields were filled.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Question</TableHead>
                      <TableHead>Answer</TableHead>
                      <TableHead className="hidden md:table-cell">From</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {answers.map((a, i) => (
                      <TableRow key={i}>
                        <TableCell className="whitespace-normal">{a.question}</TableCell>
                        <TableCell className="whitespace-normal font-medium">{a.answer}</TableCell>
                        <TableCell className="hidden whitespace-normal text-xs text-muted-foreground md:table-cell">
                          {SOURCE_LABEL[a.source] ?? a.source}
                          {a.basis && <span className="block opacity-80">{a.basis}</span>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        )}

        {shots.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Screenshots</CardTitle>
              <CardDescription>Taken at each step. Click to open full size.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {shots.map((f) => (
                <a key={f} href={`/applications/${app.id}/files/${encodeURIComponent(f)}`} target="_blank" rel="noreferrer" className="grid gap-1">
                  {/* eslint-disable-next-line @next/next/no-img-element -- local screenshots, no optimisation needed */}
                  <img src={`/applications/${app.id}/files/${encodeURIComponent(f)}`} alt={f} className="rounded-lg border" loading="lazy" />
                  <span className="text-xs text-muted-foreground">{f.replace(/^\d+-|\.png$/g, "").replace(/-/g, " ")}</span>
                </a>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}

function EmailCard({ email, gmailAccount }: { email: SentEmail; gmailAccount: string | null }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{email.sentAt ? "Email sent" : "Email (dry run: not sent)"}</CardTitle>
        <CardDescription>
          {email.sentAt
            ? `Sent from your Gmail on ${new Date(email.sentAt).toLocaleString()}; the company's reply shows up here when it arrives.`
            : "What would be sent. Turn off Email dry run in Settings once these read right."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground">To</dt>
          <dd className="font-medium">{email.to}</dd>
          <dt className="text-muted-foreground">Subject</dt>
          <dd className="font-medium">{email.subject}</dd>
          <dt className="text-muted-foreground">Attached</dt>
          <dd>{email.attachments.join(", ")}</dd>
        </dl>
        {email.messageId && (
          <a
            href={gmailLink(email.messageId, gmailAccount)}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: "outline", size: "sm", className: "w-fit" })}
          >
            <ExternalLink /> Open in Gmail
          </a>
        )}
        <p className="whitespace-pre-wrap rounded-lg border p-3">{email.body}</p>
      </CardContent>
    </Card>
  );
}

function BidCard({ bid, status }: { bid: Bid; status: string }) {
  const price = `${bid.amount.toLocaleString()} ${bid.currency}${bid.kind === "hourly" ? " per hour" : ""}`;
  const title = bid.decision === "skip" ? "Not bid" : status === "submitted" ? "Bid placed" : status === "dry_run" ? "Would bid (dry run)" : "Bid";
  const client = bid.client;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription className="text-foreground">{bid.reason}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
          {[
            ["Price", price],
            ["Estimate", `${bid.hours} h, ${bid.days} day${bid.days === 1 ? "" : "s"}`],
            ["Earns", bid.hourlyUsd !== null ? `$${bid.hourlyUsd}/h` : "?"],
            ["Your minimum", bid.floorUsd !== null ? `$${Math.round(bid.floorUsd * 100) / 100}/h` : "not set"],
          ].map(([k, v]) => (
            <div key={k} className="grid gap-0.5">
              <dt className="text-xs text-muted-foreground">{k}</dt>
              <dd className="font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        {client && (
          <p className="text-xs text-muted-foreground">
            Client: payment {client.paymentVerified ? "verified" : "not verified"}, {client.reviews ?? 0} reviews
            {client.rating ? `, rated ${client.rating.toFixed(1)}/5` : ""}
            {client.country ? `, ${client.country}` : ""}
          </p>
        )}
        {bid.proposal && (
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Proposal{bid.decision === "skip" ? " (not sent)" : ""}</span>
            <p className="whitespace-pre-wrap rounded-lg border p-3">{bid.proposal}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
