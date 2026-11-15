import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./client.ts";
import { dropStrayQuestions } from "./applications.ts";
import { application, applicationEvent, job, search } from "./schema.ts";

/** A job that stays when its search is deleted: applied to, or with an application that went out, was replied to, or is being filled now. */
const keptJob = () =>
  sql`(${job.status} = 'applied' or exists (
    select 1 from ${application} where ${application.jobId} = ${job.id} and (
      ${application.status} in ('submitted', 'in_progress')
      or exists (select 1 from ${applicationEvent} where ${applicationEvent.applicationId} = ${application.id} and ${applicationEvent.source} = 'email')
    )))`;

/** What deleting a search would do: jobs and unsent applications that go, jobs that stay. */
export async function previewSearchDelete(db: Db, id: string): Promise<{ jobs: number; applications: number; kept: number }> {
  const [row] = await db
    .select({
      jobs: sql<number>`count(*) filter (where not ${keptJob()})`.mapWith(Number),
      kept: sql<number>`count(*) filter (where ${keptJob()})`.mapWith(Number),
      applications: sql<number>`(select count(*) from ${application} where ${application.jobId} in (select ${job.id} from ${job} where ${job.searchId} = ${id} and not ${keptJob()}))`.mapWith(Number),
    })
    .from(job)
    .where(eq(job.searchId, id));
  return { jobs: row?.jobs ?? 0, applications: row?.applications ?? 0, kept: row?.kept ?? 0 };
}

/**
 * Delete a search and everything it found that never went out: its jobs, with their
 * applications that weren't sent (queued, dry runs, waiting on you, unconfirmed, failed,
 * cancelled) and tailored CVs. What stays (without a search), so nothing sent or replied
 * to is lost: jobs you applied to, applications that were sent, ones a company replied
 * about, and the one being filled right now (deleting it mid-run could let the form go
 * out with nothing to record it).
 * Returns the deleted applications' ids, for removing their files.
 */
export async function deleteSearchAndJobs(db: Db, id: string): Promise<{ deleted: number; kept: number; applicationIds: string[] }> {
  const kept = keptJob();
  const result = await db.transaction(async (tx) => {
    const doomed = await tx
      .select({ id: job.id })
      .from(job)
      .where(and(eq(job.searchId, id), sql`not ${kept}`));
    const jobIds = doomed.map((j) => j.id);
    const apps = jobIds.length ? await tx.select({ id: application.id }).from(application).where(inArray(application.jobId, jobIds)) : [];
    // Applications, their events and tailored CVs go with the job (on delete cascade).
    if (jobIds.length) await tx.delete(job).where(inArray(job.id, jobIds));
    const [left] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(job).where(eq(job.searchId, id));
    await tx.delete(search).where(eq(search.id, id));
    return { deleted: jobIds.length, kept: left?.n ?? 0, applicationIds: apps.map((a) => a.id) };
  });
  // Questions only those applications asked.
  await dropStrayQuestions(db);
  return result;
}
