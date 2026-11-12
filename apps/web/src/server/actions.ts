"use server";

import { addSkills, classifySkills, Profile, withReferencedSkills, type ProfileInput } from "@jf/core";
import { profile } from "@jf/db";
import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { answerPendingQuestion, answerPendingQuestionWithFile, draftPendingAnswer, syncPendingQuestions, type DraftAnswer } from "@jf/apply";
import { rescoreAll } from "@jf/discovery";
import { db } from "./db";
import { getLlm } from "./llm";

export type FieldError = { path: string; message: string };
export type SaveResult = { ok: true; version: number; saved: Profile; /** Applications restarted because their questions are now answered. */ restarted: number } | { ok: false; errors: FieldError[] };

export async function saveProfile(input: ProfileInput): Promise<SaveResult> {
  const parsed = Profile.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        // Empty optional fields are dropped before validation, so "received undefined" means a required field is blank.
        message: i.message.includes("received undefined") ? "Required" : i.message,
      })),
    };
  }
  const saved = withReferencedSkills(parsed.data);
  const [row] = await db
    .insert(profile)
    .values({ id: 1, data: saved })
    .onConflictDoUpdate({
      target: profile.id,
      set: { data: saved, version: sql`${profile.version} + 1`, updatedAt: new Date() },
    })
    .returning({ version: profile.version });
  revalidatePath("/", "layout");
  // Match scores depend on the profile; recompute them from stored requirements (no LLM calls).
  await rescoreAll(db, saved);
  // New screening answers may unblock applications that stopped on a question.
  const { requeued } = await syncPendingQuestions(db, saved);
  return { ok: true, version: row!.version, saved, restarted: requeued };
}


/** Add skills (e.g. requirements a job lists that you have but your profile didn't). */
export async function addProfileSkills(names: string[]): Promise<{ ok: true; added: string[] } | { ok: false; error: string }> {
  const [row] = await db.select().from(profile).where(eq(profile.id, 1));
  const current = Profile.safeParse(row?.data);
  if (!current.success) return { ok: false, error: "Save your profile first." };
  const { profile: next, added } = addSkills(current.data, names);
  if (!added.length) return { ok: true, added };
  await db
    .update(profile)
    .set({ data: next, version: sql`${profile.version} + 1`, updatedAt: new Date() })
    .where(eq(profile.id, 1));
  await rescoreAll(db, next);
  revalidatePath("/", "layout");
  return { ok: true, added };
}

/** Answer a question an application stopped on; it becomes a screening answer in the profile. */
export async function answerQuestion(id: string, answer: string): Promise<{ ok: true; requeued: number } | { ok: false; error: string }> {
  try {
    const { requeued } = await answerPendingQuestion(db, id, answer);
    revalidatePath("/", "layout");
    return { ok: true, requeued };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The AI's answer to a pending question, from your profile. Nothing is saved: it goes in the box for you to check. */
export async function draftQuestionAnswer(id: string): Promise<({ ok: true } & DraftAnswer) | { ok: false; error: string }> {
  try {
    return { ok: true, ...(await draftPendingAnswer(db, await getLlm(), id)) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Answer an upload question with a file (FormData: id, file). */
export async function answerQuestionWithFile(
  formData: FormData,
): Promise<{ ok: true; requeued: number; answer: string } | { ok: false; error: string }> {
  const id = String(formData.get("id") ?? "");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a file first." };
  try {
    const res = await answerPendingQuestionWithFile(db, id, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
    revalidatePath("/", "layout");
    return { ok: true, ...res };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Categories for skills that have none (AI, reusing the existing ones). Nothing is saved:
 * the editor applies them to the draft for you to review.
 */
export async function suggestSkillCategories(
  skills: string[],
  existing: string[],
): Promise<{ ok: true; categories: Record<string, string> } | { ok: false; error: string }> {
  if (!skills.length) return { ok: true, categories: {} };
  try {
    const found = await classifySkills(await getLlm(), { skills: skills.slice(0, 400), existing });
    return { ok: true, categories: Object.fromEntries(found) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
