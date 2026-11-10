"use server";

import { parseSearchQuery } from "@jf/discovery";
import { job, search } from "@jf/db";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "./db";

export interface SearchInput {
  id?: string;
  name: string;
  source: string;
  query: unknown;
  intervalHours: number;
  enabled: boolean;
  /** Apply automatically (Easy Apply) to jobs scoring at least `minScore`. */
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
    autoApply: input.autoApply && parsed.source === "linkedin",
    minScore: Math.min(100, Math.max(0, Math.round(input.minScore))),
  };
  const [row] = input.id
    ? await db.update(search).set(values).where(eq(search.id, input.id)).returning({ id: search.id })
    : await db.insert(search).values(values).returning({ id: search.id });
  if (!row) return { ok: false, error: "Search not found." };
  revalidatePath("/searches");
  return { ok: true, id: row.id };
}

export async function deleteSearch(id: string) {
  await db.delete(search).where(eq(search.id, id));
  revalidatePath("/searches");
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
