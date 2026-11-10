import "server-only";
import { Profile, type ProfileInput } from "@jf/core";
import { application, cvVersion, getApplySettings, getLlmConfig, job, llmCall, profile } from "@jf/db";
import { count, desc, eq, gte, sql } from "drizzle-orm";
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

export async function loadLlmSettings() {
  await connection();
  const { config, isDefault } = await getLlmConfig(db);
  // Only names, never values, and only key-like variables.
  const setKeys = Object.keys(process.env).filter((k) => /_API_KEY$/.test(k) && process.env[k]);
  return { config, isDefault, setKeys };
}

/** Per backend/model over the last `days`: attempts, failures, tokens, cost. */
export async function loadLlmUsage(days = 7) {
  await connection();
  const since = new Date(Date.now() - days * 86_400_000);
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  return db
    .select({
      backend: llmCall.backend,
      model: llmCall.model,
      calls: count(),
      // Raw sql params bypass Drizzle's Date mapping, so pass an ISO string.
      today: sql<number>`count(*) filter (where ${llmCall.at} >= ${dayStart.toISOString()}::timestamptz)`.mapWith(Number),
      failures: sql<number>`count(*) filter (where not ${llmCall.ok})`.mapWith(Number),
      rateLimited: sql<number>`count(*) filter (where ${llmCall.reason} = 'rate_limited')`.mapWith(Number),
      tokens: sql<number>`coalesce(sum(${llmCall.inputTokens}), 0) + coalesce(sum(${llmCall.outputTokens}), 0)`.mapWith(Number),
      costUsd: sql<number>`coalesce(sum(${llmCall.costUsd}) filter (where not ${llmCall.costIsNominal}), 0)`.mapWith(Number),
      nominalUsd: sql<number>`coalesce(sum(${llmCall.costUsd}) filter (where ${llmCall.costIsNominal}), 0)`.mapWith(Number),
      avgLatencyMs: sql<number>`coalesce(avg(${llmCall.latencyMs}) filter (where ${llmCall.ok}), 0)`.mapWith(Number),
    })
    .from(llmCall)
    .where(gte(llmCall.at, since))
    .groupBy(llmCall.backend, llmCall.model)
    .orderBy(desc(count()));
}
