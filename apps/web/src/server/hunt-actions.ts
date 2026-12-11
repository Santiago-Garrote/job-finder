"use server";

import { jobHunt, search } from "@jf/db";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "./db";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const refresh = () => {
  revalidatePath("/hunts", "layout");
  revalidatePath("/searches");
};

const HuntInput = z.object({
  name: z.string().trim().min(1, "Give it a name."),
  goal: z.string(),
  yes: z.string(),
  paused: z.boolean(),
});
export type HuntInput = z.infer<typeof HuntInput>;

export async function createHunt(name: string): Promise<Result<{ id: string }>> {
  if (!name.trim()) return { ok: false, error: "Give it a name." };
  const [row] = await db.insert(jobHunt).values({ name: name.trim(), yes: "An interview" }).returning({ id: jobHunt.id });
  refresh();
  return { ok: true, id: row!.id };
}

export async function saveHunt(id: string, input: HuntInput): Promise<Result> {
  const parsed = HuntInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => i.message).join(" ") };
  await db.update(jobHunt).set(parsed.data).where(eq(jobHunt.id, id));
  refresh();
  return { ok: true };
}

/**
 * Delete a hunt. Its searches, jobs and applications aren't deleted: they go to the
 * first hunt. The first hunt can't be deleted while it's the only one.
 */
export async function deleteHunt(id: string): Promise<Result> {
  const all = await db.select({ id: jobHunt.id }).from(jobHunt);
  if (all.length <= 1) return { ok: false, error: "It's the only hunt: there'd be nowhere for its searches to go." };
  await db.update(search).set({ huntId: null }).where(eq(search.huntId, id));
  // Searches without a hunt belong to the first one (whichever that is now).
  await db.delete(jobHunt).where(eq(jobHunt.id, id));
  refresh();
  return { ok: true };
}

/** A search, with the jobs it found, now belongs to another hunt. */
export async function moveSearch(searchId: string, huntId: string): Promise<void> {
  await db.update(search).set({ huntId }).where(eq(search.id, searchId));
  refresh();
}
