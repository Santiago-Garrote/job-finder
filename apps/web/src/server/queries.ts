import "server-only";
import { Profile, type ProfileInput } from "@jf/core";
import { application, cvVersion, getApplySettings, job, profile } from "@jf/db";
import { count, desc, eq } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "./db";

// Every loader awaits connection(): Postgres reads must happen per request, never at prerender.

export async function loadProfile(): Promise<{ data: ProfileInput; version: number } | null> {
  await connection();
  const [row] = await db.select().from(profile).where(eq(profile.id, 1));
  return row ? { data: row.data, version: row.version } : null;
}

/** The stored profile, validated. Null when none has been saved yet. */
export async function loadValidProfile() {
  const row = await loadProfile();
  if (!row) return null;
  return { profile: Profile.parse(row.data), version: row.version };
}

export async function loadCv(id: string) {
  await connection();
  const [row] = await db
    .select({ cv: cvVersion, job })
    .from(cvVersion)
    .leftJoin(job, eq(cvVersion.jobId, job.id))
    .where(eq(cvVersion.id, id));
  return row ?? null;
}

export async function loadRecentCvs(limit = 10) {
  await connection();
  return db
    .select({
      id: cvVersion.id,
      createdAt: cvVersion.createdAt,
      company: job.company,
      title: job.title,
      matchScore: job.matchScore,
      issues: cvVersion.issues,
    })
    .from(cvVersion)
    .innerJoin(job, eq(cvVersion.jobId, job.id))
    .orderBy(desc(cvVersion.createdAt))
    .limit(limit);
}

export async function loadOverview() {
  await connection();
  const [[jobs], [cvs], [apps], settings] = await Promise.all([
    db.select({ n: count() }).from(job),
    db.select({ n: count() }).from(cvVersion).where(eq(cvVersion.kind, "tailored")),
    db.select({ n: count() }).from(application).where(eq(application.status, "submitted")),
    getApplySettings(db),
  ]);
  return { jobs: jobs?.n ?? 0, tailored: cvs?.n ?? 0, submitted: apps?.n ?? 0, settings };
}
