import type { LlmProvider } from "@jf/core/llm";
import { application, applicationEvent, confirmSubmitted, job, mailMessage, unconfirmedSubmit, type Db } from "@jf/db";
import { and, eq, inArray, isNotNull, lt, notExists, or, sql } from "drizzle-orm";
import { classifyMail, type MailText } from "./classify.ts";
import { matchApplication, type ApplicationRef } from "./match.ts";

/**
 * Applications an email can be about: sent ones, ones whose submit the site never
 * confirmed (the email settles them), and ones being sent right now (the company's
 * "we got it" can arrive before the page says anything).
 */
export async function applicationRefs(db: Db): Promise<ApplicationRef[]> {
  const rows = await db
    .select({
      id: application.id,
      company: job.company,
      title: job.title,
      applyUrl: job.applyUrl,
      submittedAt: application.submittedAt,
      lastAttemptAt: application.lastAttemptAt,
      createdAt: application.createdAt,
    })
    .from(application)
    .innerJoin(job, eq(application.jobId, job.id))
    .where(or(eq(application.status, "submitted"), eq(application.status, "in_progress"), unconfirmedSubmit()));
  return rows.map((r) => ({ id: r.id, company: r.company, title: r.title, applyUrl: r.applyUrl, appliedAt: r.submittedAt ?? r.lastAttemptAt ?? r.createdAt }));
}

export interface IncomingMail extends MailText {
  messageId: string;
  uid: number;
  receivedAt: Date;
}

export type MailOutcome =
  | { state: "duplicate" }
  | { state: "matched"; applicationId: string; kind: string; event: boolean; /** It settled a submit the site never confirmed. */ confirmed: boolean }
  | { state: "unmatched" | "ignored"; kind: string };

const excerptOf = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 1000);

/**
 * Record one job-related email: match it to an application, classify it, and add an
 * event when it says something (received, interview, rejected…). Emails it can't match
 * wait in "unmatched" for you; ones that are neither matched nor meaningful are ignored.
 * The AI only classifies matched emails the patterns can't place.
 */
export async function processMail(db: Db, mail: IncomingMail, opts: { llm: LlmProvider | null; apps?: ApplicationRef[] }): Promise<MailOutcome> {
  const [seen] = await db.select({ id: mailMessage.id }).from(mailMessage).where(eq(mailMessage.messageId, mail.messageId));
  if (seen) return { state: "duplicate" };

  const match = matchApplication(mail, opts.apps ?? (await applicationRefs(db)));
  const { kind, by } = await classifyMail(mail, match ? opts.llm : null);
  const state = match ? "matched" : kind === "other" ? "ignored" : "unmatched";

  const [row] = await db
    .insert(mailMessage)
    .values({
      messageId: mail.messageId,
      uid: mail.uid,
      fromAddress: mail.fromAddress,
      fromName: mail.fromName,
      subject: mail.subject,
      excerpt: excerptOf(mail.text),
      receivedAt: mail.receivedAt,
      kind,
      classifiedBy: by,
      applicationId: match?.id,
      state,
    })
    .onConflictDoNothing()
    .returning({ id: mailMessage.id });
  if (!row) return { state: "duplicate" };

  if (!match) return { state: kind === "other" ? "ignored" : "unmatched", kind };
  const event = kind !== "other";
  if (event) await addEmailEvent(db, row.id, match.id, kind, mail.subject, mail.receivedAt);
  // The company wrote about it, so it reached them: an unconfirmed submit counts as sent.
  const confirmed = await confirmSubmitted(db, match.id, "email");
  return { state: "matched", applicationId: match.id, kind, event, confirmed };
}

/** The event for an email (one per email). */
export async function addEmailEvent(db: Db, mailId: string, applicationId: string, kind: string, subject: string, at: Date) {
  await db
    .insert(applicationEvent)
    .values({ applicationId, type: kind as typeof applicationEvent.$inferInsert.type, note: subject, at, source: "email", mailId })
    .onConflictDoNothing();
}

/**
 * Mark applications with no reply after `days` as ghosted (once); an automatic "we received
 * your application" doesn't count as a reply. A later reply
 * still shows up as a newer event, so the status recovers by itself.
 */
export async function markGhosted(db: Db, days = 30): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const stale = await db
    .select({ id: application.id })
    .from(application)
    .where(
      and(
        eq(application.status, "submitted"),
        isNotNull(application.submittedAt),
        lt(application.submittedAt, sql`${cutoff}::timestamptz`),
        notExists(
          db
            .select({ one: sql`1` })
            .from(applicationEvent)
            .where(and(eq(applicationEvent.applicationId, application.id), inArray(applicationEvent.type, ["viewed", "response", "assessment", "interview", "offer", "rejected", "ghosted", "withdrawn"]))),
        ),
      ),
    );
  if (stale.length) {
    await db.insert(applicationEvent).values(stale.map((s) => ({ applicationId: s.id, type: "ghosted" as const, note: `No reply in ${days} days`, source: "system" as const })));
  }
  return stale.length;
}
