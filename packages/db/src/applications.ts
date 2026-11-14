import { and, eq, sql } from "drizzle-orm";
import type { Db } from "./client.ts";
import { application, job, pendingQuestion } from "./schema.ts";

/**
 * Questions no application is waiting on any more: the ones that asked them were
 * cancelled, sent, deleted with their search, or got past them. A question several
 * applications ask stays while any of them still waits (queued, running or on you).
 * Keys match questionKey in @jf/apply: lowercased, whitespace collapsed.
 */
export async function dropStrayQuestions(db: Db): Promise<number> {
  const gone = await db
    .delete(pendingQuestion)
    .where(
      sql`not exists (
        select 1 from ${application} a, jsonb_array_elements_text(coalesce(a.missing, '[]'::jsonb)) m
        where a.status in ('needs_attention', 'queued', 'in_progress')
          and trim(regexp_replace(lower(m), '\\s+', ' ', 'g')) = ${pendingQuestion.key}
      )`,
    )
    .returning({ id: pendingQuestion.id });
  return gone.length;
}

/** You don't want this one any more: cancelled, and the questions only it asked go with it. */
export async function cancelApplication(db: Db, applicationId: string) {
  await db.update(application).set({ status: "cancelled", handoff: null }).where(eq(application.id, applicationId));
  await dropStrayQuestions(db);
}

/** Submit was pressed but the site never confirmed it: waiting for an email from the company, or for you. */
export const unconfirmedSubmit = () => sql`(${application.status} = 'needs_attention' and ${application.handoff}->>'kind' = 'confirm')`;

/**
 * It went through after all (the company's email, or you said so): sent as of the
 * attempt that pressed submit, the job applied. False when it wasn't waiting on that.
 */
export async function confirmSubmitted(db: Db, applicationId: string, by: "email" | "you"): Promise<boolean> {
  const [row] = await db
    .update(application)
    .set({
      status: "submitted",
      submittedAt: sql`coalesce(${application.lastAttemptAt}, now())`,
      error: null,
      missing: null,
      handoff: sql`${application.handoff} || jsonb_build_object('state', 'done', 'settledBy', ${by}::text)`,
    })
    .where(and(eq(application.id, applicationId), unconfirmedSubmit()))
    .returning({ jobId: application.jobId });
  if (row) await db.update(job).set({ status: "applied" }).where(eq(job.id, row.jobId));
  return !!row;
}

/**
 * The company wrote about it (received, viewed, rejected…), so it reached them, however it
 * ended here: one waiting on you (a captcha you solved, a form you finished, a site you
 * applied on yourself) or one that failed after all counts as sent. False when it already was.
 */
export async function sentPerEmail(db: Db, applicationId: string, at: Date): Promise<boolean> {
  const [row] = await db
    .update(application)
    .set({
      status: "submitted",
      submittedAt: sql`coalesce(${application.submittedAt}, ${application.lastAttemptAt}, ${at.toISOString()}::timestamptz)`,
      error: null,
      missing: null,
      handoff: sql`case when ${application.handoff} is null then null else ${application.handoff} || jsonb_build_object('state', 'done', 'settledBy', 'email') end`,
    })
    .where(and(eq(application.id, applicationId), sql`(${application.status} in ('needs_attention', 'external', 'failed') or (${application.status} = 'cancelled' and ${application.error} ilike 'Already applied%'))`))
    .returning({ jobId: application.jobId });
  if (row) await db.update(job).set({ status: "applied" }).where(eq(job.id, row.jobId));
  return !!row;
}

/** Run an application again (after fixing what stopped it, or "it didn't go through"): the worker starts it within a minute. */
export async function retryApplication(db: Db, applicationId: string) {
  await db.update(application).set({ status: "queued", error: null, retryNow: true, handoff: null }).where(eq(application.id, applicationId));
}

/** You finished it by hand (e.g. on the company site), or said an unconfirmed submit went through. */
export async function markApplicationSubmitted(db: Db, applicationId: string) {
  if (await confirmSubmitted(db, applicationId, "you")) return;
  const [row] = await db
    .update(application)
    .set({ status: "submitted", submittedAt: new Date(), error: null, handoff: null })
    .where(eq(application.id, applicationId))
    .returning({ jobId: application.jobId });
  if (row) await db.update(job).set({ status: "applied" }).where(eq(job.id, row.jobId));
  await dropStrayQuestions(db);
}

/**
 * Your turn on a stopped application: the worker opens it in a visible window within a
 * few seconds, filled in as far as it can (see runHandoff). False when it wasn't waiting.
 */
export async function requestHandoff(db: Db, applicationId: string): Promise<boolean> {
  const rows = await db
    .update(application)
    .set({ handoff: sql`${application.handoff} || '{"state":"requested"}'::jsonb` })
    .where(and(eq(application.id, applicationId), sql`${application.handoff}->>'state' = 'waiting'`))
    .returning({ id: application.id });
  return rows.length > 0;
}
