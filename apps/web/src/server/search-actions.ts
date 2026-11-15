"use server";

import { rm } from "node:fs/promises";
import path from "node:path";
import { storageDir } from "@jf/apply";
import { Profile } from "@jf/core";
import { draftSearches, parseSearchQuery, type SearchDraft } from "@jf/discovery";
import { deleteSearchAndJobs, job, profile, search } from "@jf/db";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "./db";
import { getLlm } from "./llm";

export interface SearchInput {
  id?: string;
  name: string;
  source: string;
  query: unknown;
  intervalHours: number;
  enabled: boolean;
  /** Apply automatically (or, for Freelancer.com, let the AI bid) to jobs scoring at least `minScore`. */
  autoApply: boolean;
  minScore: number;
}

export type SearchResult = { ok: true; id: string } | { ok: false; error: string };

export async function saveSearch(input: SearchInput): Promise<SearchResult> {
  if (!input.name.trim()) return { ok: false, error: "Give the search a name." };
  let parsed;
  try {
    parsed = parseSearchQuery(input.source, input.query);
  } catch (e) {
    return { ok: false, error: e instanceof z.ZodError ? z.prettifyError(e) : String(e) };
  }
  const values = {
    name: input.name.trim(),
    source: parsed.source,
    query: parsed.query,
    intervalHours: Math.min(168, Math.max(1, Math.round(input.intervalHours))),
    enabled: input.enabled,
    autoApply: input.autoApply,
    minScore: Math.min(100, Math.max(0, Math.round(input.minScore))),
  };
  const [row] = input.id
    ? await db.update(search).set(values).where(eq(search.id, input.id)).returning({ id: search.id })
    : await db.insert(search).values(values).returning({ id: search.id });
  if (!row) return { ok: false, error: "Search not found." };
  revalidatePath("/searches");
  return { ok: true, id: row.id };
}

/**
 * Delete a search and everything it found that never went out, its unsent applications
 * included, with their screenshots and saved pages; what was sent or replied to stays
 * (deleteSearchAndJobs).
 */
export async function deleteSearch(id: string): Promise<{ deleted: number; kept: number; applications: number }> {
  const { deleted, kept, applicationIds } = await deleteSearchAndJobs(db, id);
  await Promise.all(applicationIds.map((a) => rm(path.join(storageDir(), "applications", a), { recursive: true, force: true }).catch(() => {})));
  revalidatePath("/", "layout");
  return { deleted, kept, applications: applicationIds.length };
}

export async function setSearchEnabled(id: string, enabled: boolean) {
  await db.update(search).set({ enabled }).where(eq(search.id, id));
  revalidatePath("/searches");
}

const JobStatus = z.enum(["new", "shortlisted", "skipped", "applied", "closed"]);

export async function setJobStatus(id: string, status: z.infer<typeof JobStatus>) {
  await db.update(job).set({ status: JobStatus.parse(status) }).where(eq(job.id, id));
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${id}`);
}

export type DraftResult = { ok: true; drafts: SearchDraft[] } | { ok: false; error: string };

/**
 * Searches written by the AI from your description, with your profile and existing
 * searches as context. Nothing is saved: the drafts open in the form for review.
 */
export async function draftSearchesFromText(description: string): Promise<DraftResult> {
  const text = description.trim();
  if (text.length < 5) return { ok: false, error: "Describe the jobs you're looking for first." };
  if (text.length > 2000) return { ok: false, error: "That's a bit long; keep it under 2000 characters." };
  const [[row], existing] = await Promise.all([
    db.select({ data: profile.data }).from(profile).where(eq(profile.id, 1)),
    db.select({ name: search.name }).from(search),
  ]);
  const p = Profile.safeParse(row?.data);
  const summary = p.success
    ? [
        p.data.basics.headline,
        p.data.basics.location && `Lives in ${p.data.basics.location}`,
        p.data.experiences.length && `Experience: ${p.data.experiences.map((e) => `${e.title} at ${e.company}`).join("; ")}`,
        p.data.skills.length && `Skills: ${p.data.skills.map((s) => s.name).slice(0, 40).join(", ")}`,
      ]
        .filter(Boolean)
        .join("\n")
    : undefined;
  try {
    const drafts = await draftSearches(await getLlm(), text, { profile: summary, existing: existing.map((s) => s.name) });
    return { ok: true, drafts };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
