"use server";

import {
  application,
  cancelApplication as cancelApplicationInDb,
  ApplySettings,
  markApplicationSubmitted as markSubmitted,
  requestHandoff,
  retryApplication as requeue,
  setApplySettings,
} from "@jf/db";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "./db";

export async function saveApplySettings(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = ApplySettings.partial().safeParse(input);
  if (!parsed.success) return { ok: false, error: z.prettifyError(parsed.error) };
  // Zod fills defaults even for fields left out of a partial; keep only what this part of Settings sent, or saving one part resets the others.
  const sent = new Set(Object.keys(input as object));
  const patch: Partial<ApplySettings> = Object.fromEntries(Object.entries(parsed.data).filter(([k]) => sent.has(k)));
  if ((patch.minGapSeconds ?? 0) > (patch.maxGapSeconds ?? Infinity)) {
    return { ok: false, error: "The shortest gap can't be longer than the longest." };
  }
  await setApplySettings(db, patch);
  // Every page showing the mode (job pages, Applications) has to reflect it right away.
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Run an application again (after fixing what stopped it); the worker starts it within a minute. */
export async function retryApplication(id: string) {
  await requeue(db, id);
  revalidatePath("/applications");
  revalidatePath("/hunts", "layout");
  revalidatePath(`/applications/${id}`);
}

/** You finished it by hand (e.g. on the company site), or said an unconfirmed submit went through. */
export async function markApplicationSubmitted(id: string) {
  await markSubmitted(db, id);
  revalidatePath("/applications");
  revalidatePath("/hunts", "layout");
  revalidatePath(`/applications/${id}`);
}

/**
 * Your turn on a stopped application: the worker opens it in a visible window within a
 * few seconds, filled in as far as it can (see runHandoff).
 */
export async function openHandoff(id: string) {
  await requestHandoff(db, id);
  revalidatePath(`/applications/${id}`);
}

export async function cancelApplication(id: string) {
  await cancelApplicationInDb(db, id);
  revalidatePath("/applications");
  revalidatePath("/hunts", "layout");
  revalidatePath(`/applications/${id}`);
}
