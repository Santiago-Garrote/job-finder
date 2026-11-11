"use server";

import { application, ApplySettings, confirmSubmitted, job, setApplySettings } from "@jf/db";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "./db";

export async function saveApplySettings(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = ApplySettings.partial().safeParse(input);
  if (!parsed.success) return { ok: false, error: z.prettifyError(parsed.error) };
  if ((parsed.data.minGapSeconds ?? 0) > (parsed.data.maxGapSeconds ?? Infinity)) {
    return { ok: false, error: "The shortest gap can't be longer than the longest." };
  }
  await setApplySettings(db, parsed.data);
  // Every page showing the mode (job pages, Applications) has to reflect it right away.
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Run an application again (after fixing what stopped it); the worker starts it within a minute. */
export async function retryApplication(id: string) {
  await db.update(application).set({ status: "queued", error: null, retryNow: true, handoff: null }).where(eq(application.id, id));
  revalidatePath("/applications");
  revalidatePath(`/applications/${id}`);
}

/** You finished it by hand (e.g. on the company site), or said an unconfirmed submit went through. */
export async function markApplicationSubmitted(id: string) {
  if (await confirmSubmitted(db, id, "you")) {
    revalidatePath("/applications");
    revalidatePath(`/applications/${id}`);
    return;
  }
  const [row] = await db
    .update(application)
    .set({ status: "submitted", submittedAt: new Date(), error: null, handoff: null })
    .where(eq(application.id, id))
    .returning({ jobId: application.jobId });
  if (row) await db.update(job).set({ status: "applied" }).where(eq(job.id, row.jobId));
  revalidatePath("/applications");
  revalidatePath(`/applications/${id}`);
}

/**
 * Your turn on a stopped application: the worker opens it in a visible window within a
 * few seconds, filled in as far as it can (see runHandoff).
 */
export async function openHandoff(id: string) {
  await db
    .update(application)
    .set({ handoff: sql`${application.handoff} || '{"state":"requested"}'::jsonb` })
    .where(and(eq(application.id, id), sql`${application.handoff}->>'state' = 'waiting'`));
  revalidatePath(`/applications/${id}`);
}

export async function cancelApplication(id: string) {
  await db.update(application).set({ status: "cancelled" }).where(eq(application.id, id));
  revalidatePath("/applications");
  revalidatePath(`/applications/${id}`);
}
