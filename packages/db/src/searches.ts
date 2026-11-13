import { and, eq, sql } from "drizzle-orm";
import type { Db } from "./client.ts";
import { dropStrayQuestions } from "./applications.ts";
import { application, job, search } from "./schema.ts";

/** Applications that are history, not just plans: sent, being sent, waiting on you, or handed to you. */
const KEEP_STATUSES = ["submitted", "in_progress", "needs_attention", "external", "failed"] as const;

/**
 * Delete a search and the jobs it found, with their queued applications, dry runs and
 * tailored CVs. Jobs you've applied to, or whose application is waiting on you, stay
 * (without a search), so what was sent and the replies to it aren't lost.
 */
export async function deleteSearchAndJobs(db: Db, id: string): Promise<{ deleted: number; kept: number }> {
  const kept = sql`(${job.status} = 'applied' or exists (select 1 from ${application} where ${application.jobId} = ${job.id} and ${application.status} in (${sql.join(
    KEEP_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  )})))`;
  const result = await db.transaction(async (tx) => {
    const gone = await tx
      .delete(job)
      .where(and(eq(job.searchId, id), sql`not ${kept}`))
      .returning({ id: job.id });
    const [left] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(job).where(eq(job.searchId, id));
    await tx.delete(search).where(eq(search.id, id));
    return { deleted: gone.length, kept: left?.n ?? 0 };
  });
  // Questions only those jobs asked.
  await dropStrayQuestions(db);
  return result;
}
