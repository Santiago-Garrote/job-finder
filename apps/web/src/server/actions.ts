"use server";

import { Profile, withReferencedSkills, type ProfileInput } from "@jf/core";
import { profile } from "@jf/db";
import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { rescoreAll } from "@jf/discovery";
import { db } from "./db";

export type FieldError = { path: string; message: string };
export type SaveResult = { ok: true; version: number; saved: Profile } | { ok: false; errors: FieldError[] };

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
  return { ok: true, version: row!.version, saved };
}

