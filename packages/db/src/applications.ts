import { and, eq, sql } from "drizzle-orm";
import type { Db } from "./client.ts";
import { application, job } from "./schema.ts";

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
