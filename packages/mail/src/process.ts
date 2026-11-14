import type { LlmProvider } from "@jf/core/llm";
import { application, applicationEvent, confirmSubmitted, job, mailMessage, sentPerEmail, type Db } from "@jf/db";
import { and, desc, eq, inArray, isNotNull, lt, notExists, or, sql } from "drizzle-orm";
import { classifyMail, type MailText } from "./classify.ts";
import { linkedinJobIds, matchApplication, type ApplicationRef } from "./match.ts";

/**
 * Applications an email can be about: every one that was tried, not only the sent ones.
 * A company's "we got it" can arrive while one waits on you (a captcha you're solving, a
 * form you're finishing, a site you applied on yourself) or while it's being sent.
 */
export async function applicationRefs(db: Db): Promise<ApplicationRef[]> {
  const rows = await db
    .select({
      id: application.id,
      company: job.company,
      title: job.title,
      applyUrl: job.applyUrl,
      source: job.source,
      externalId: job.externalId,
      status: application.status,
      submittedAt: application.submittedAt,
      lastAttemptAt: application.lastAttemptAt,
      createdAt: application.createdAt,
    })
    .from(application)
    .innerJoin(job, eq(application.jobId, job.id))
    .where(
      or(
        inArray(application.status, ["submitted", "in_progress", "needs_attention", "external", "failed"]),
        and(eq(application.status, "cancelled"), sql`${application.error} ilike 'Already applied%'`),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    company: r.company,
    title: r.title,
    applyUrl: r.applyUrl,
    appliedAt: r.submittedAt ?? r.lastAttemptAt ?? r.createdAt,
    linkedinId: r.source === "linkedin" ? r.externalId : null,
    sent: r.status === "submitted" || r.status === "in_progress",
  }));
}

export interface IncomingMail extends MailText {
  messageId: string;
  uid: number;
  receivedAt: Date;
}

export type MailOutcome =
  | { state: "duplicate" }
  | { state: "matched"; applicationId: string; kind: string; event: boolean; /** It settled an application that wasn't marked sent. */ confirmed: boolean }
  | { state: "unmatched" | "ignored"; kind: string };

const excerptOf = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 1000);

/**
 * Record one job-related email: match it to an application, classify it, and add an
 * event when it says something (received, interview, rejected…). Emails it can't match
 * wait in "unmatched" for you; ones that are neither matched nor meaningful are ignored.
 * An email seen before that still has no application is looked at again (applications
 * change; a later version matches better); one already matched is left alone.
 */
export async function processMail(db: Db, mail: IncomingMail, opts: { llm: LlmProvider | null; apps?: ApplicationRef[] }): Promise<MailOutcome> {
  const [seen] = await db.select({ id: mailMessage.id, applicationId: mailMessage.applicationId }).from(mailMessage).where(eq(mailMessage.messageId, mail.messageId));
  if (seen?.applicationId) return { state: "duplicate" };

  const { kind, by } = await classifyMail(mail, opts.llm);
  const match =
    matchApplication(mail, opts.apps ?? (await applicationRefs(db))) ?? (kind === "received" ? await trackOwnLinkedInApplication(db, mail) : null);
  const state = match ? "matched" : kind === "other" ? "ignored" : "unmatched";

  const values = {
    messageId: mail.messageId,
    uid: mail.uid,
    fromAddress: mail.fromAddress,
    fromName: mail.fromName,
    subject: mail.subject,
    excerpt: excerptOf(mail.text),
    receivedAt: mail.receivedAt,
    kind,
    classifiedBy: by,
    applicationId: match?.id ?? null,
    state,
  };
  const [row] = seen
    ? await db.update(mailMessage).set(values).where(eq(mailMessage.id, seen.id)).returning({ id: mailMessage.id })
    : await db.insert(mailMessage).values(values).onConflictDoNothing().returning({ id: mailMessage.id });
  if (!row) return { state: "duplicate" };
  // Seen before and still about nothing: nothing new to report.
  if (seen && !match) return { state: "duplicate" };

  if (!match) return { state: kind === "other" ? "ignored" : "unmatched", kind };
  const event = kind !== "other";
  if (event) await addEmailEvent(db, row.id, match.id, kind, mail.subject, mail.receivedAt);
  // The company wrote about it, so it reached them. Something that says nothing (an
  // "other") still settles a submit the site never confirmed, as before.
  const confirmed = event ? await sentPerEmail(db, match.id, mail.receivedAt).then((s) => s || confirmSubmitted(db, match.id, "email")) : await confirmSubmitted(db, match.id, "email");
  return { state: "matched", applicationId: match.id, kind, event, confirmed };
}

/**
 * LinkedIn's "your application was sent to X" for a job you applied to yourself (or one
 * found by a search but sent by hand): tracked as a sent application from then on, so the
 * company's later emails find it. Null for anything else.
 */
export async function trackOwnLinkedInApplication(db: Db, mail: MailText & { receivedAt: Date }): Promise<{ id: string; by: string } | null> {
  if (!/^jobs-noreply@linkedin\.com$/i.test(mail.fromAddress)) return null;
  const company = mail.subject.match(/(?:se ha enviado tu solicitud a|your application was sent to)\s+(.+?)\s*$/i)?.[1]?.trim();
  const id = linkedinJobIds(mail.text)[0];
  if (!company || !id) return null;

  const [found] = await db.select({ id: job.id }).from(job).where(and(eq(job.source, "linkedin"), eq(job.externalId, id)));
  const jobId =
    found?.id ??
    (
      await db
        .insert(job)
        .values({ source: "linkedin", externalId: id, url: `https://www.linkedin.com/jobs/view/${id}/`, company, title: linkedInTitle(mail.text, company), applyMethod: "easy_apply", status: "applied" })
        .onConflictDoUpdate({ target: [job.source, job.externalId], set: { status: "applied" } })
        .returning({ id: job.id })
    )[0]!.id;
  await db.update(job).set({ status: "applied" }).where(eq(job.id, jobId));

  const [existing] = await db.select({ id: application.id }).from(application).where(eq(application.jobId, jobId)).orderBy(desc(application.createdAt)).limit(1);
  if (existing) {
    await sentPerEmail(db, existing.id, mail.receivedAt);
    return { id: existing.id, by: "LinkedIn job link" };
  }
  const [created] = await db
    .insert(application)
    .values({ jobId, status: "submitted", submittedAt: mail.receivedAt, lastAttemptAt: mail.receivedAt, lane: "linkedin" })
    .returning({ id: application.id });
  return { id: created!.id, by: "your own LinkedIn application" };
}

/** The job title in LinkedIn's "sent" email: the line after "…solicitud a <company>." (the company line follows it). */
export function linkedInTitle(text: string, company: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const at = lines.findIndex((l) => /solicitud a|application was sent to/i.test(l));
  const next = at >= 0 ? lines[at + 1] : undefined;
  // One line for all (the text version flattened): what follows "<company>." up to the company again.
  const flat = text.replace(/\s+/g, " ").match(new RegExp(`(?:solicitud a|sent to) ${company.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.+ (.+?) ${company.split(" ")[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"))?.[1];
  const title = (next && next.toLowerCase() !== company.toLowerCase() && !/^https?:/.test(next) ? next : flat)?.trim();
  return title && title.length <= 200 ? title : "Applied on LinkedIn";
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
