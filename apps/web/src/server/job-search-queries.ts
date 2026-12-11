import "server-only";
import { computeMetrics, jobStep, type JobStep } from "@jf/core";
import { application, applicationEvent, cvVersion, firstHuntId, getApplySettings, job, jobHunt, jobInHunt, search } from "@jf/db";
import { and, asc, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "./db";

/** A hunt as the queries need it: whether it's the first (which also has the jobs no hunt claims). */
export interface HuntRef {
  id: string;
  first: boolean;
}

/**
 * A job hunt, the job search's campaign (see DESIGN-outreach.md): its applications, each at
 * one step (to send, waiting, in a conversation, closed), and the jobs still to look at
 * (find). A view over the job tables: nothing is copied or moved. No hunt: all of them.
 */
export async function loadJobSearchApplications(hunt?: HuntRef) {
  await connection();
  const rows = await db
    .select({
      id: application.id,
      status: application.status,
      error: application.error,
      handoff: application.handoff,
      missing: application.missing,
      dryRun: application.dryRun,
      submittedAt: application.submittedAt,
      lastAttemptAt: application.lastAttemptAt,
      createdAt: application.createdAt,
      jobId: job.id,
      title: job.title,
      company: job.company,
      source: job.source,
      matchScore: job.matchScore,
      latest: sql<{ type: string; at: string; note: string | null } | null>`(select json_build_object('type', ${applicationEvent.type}, 'at', ${applicationEvent.at}, 'note', ${applicationEvent.note}) from ${applicationEvent} where ${applicationEvent.applicationId} = ${application.id} and ${applicationEvent.type} <> 'note' order by ${applicationEvent.at} desc limit 1)`,
    })
    .from(application)
    .innerJoin(job, eq(application.jobId, job.id))
    .where(hunt ? jobInHunt(hunt.id, hunt.first) : undefined)
    .orderBy(desc(sql`coalesce(${application.submittedAt}, ${application.lastAttemptAt}, ${application.createdAt})`));
  return rows.map((r) => {
    const latest = r.latest ? { ...r.latest, at: new Date(r.latest.at) } : null;
    return { ...r, latest, step: jobStep(r.status, latest?.type ?? null) as JobStep };
  });
}
export type JobSearchApplication = Awaited<ReturnType<typeof loadJobSearchApplications>>[number];

/** Jobs not applied to yet (new or shortlisted), best match first, with optional filters. */
export async function loadJobsToReview(f: { hunt?: HuntRef; source?: string; minScore?: number; limit?: number }) {
  await connection();
  const inHunt = f.hunt ? jobInHunt(f.hunt.id, f.hunt.first) : undefined;
  const where = and(
    inHunt,
    inArray(job.status, ["new", "shortlisted"]),
    sql`not exists (select 1 from ${application} where ${application.jobId} = "job"."id")`,
    f.source ? eq(job.source, f.source as typeof job.$inferSelect.source) : undefined,
    f.minScore ? gte(job.matchScore, f.minScore) : undefined,
  );
  const [rows, [total], sources] = await Promise.all([
    db
      .select({
        id: job.id,
        title: job.title,
        company: job.company,
        location: job.location,
        source: job.source,
        status: job.status,
        matchScore: job.matchScore,
        analyzed: sql<boolean>`${job.requirements} is not null`,
        discoveredAt: job.discoveredAt,
      })
      .from(job)
      .where(where)
      .orderBy(sql`${job.matchScore} desc nulls last`, desc(job.discoveredAt))
      .limit(f.limit ?? 100),
    db.select({ n: count() }).from(job).where(where),
    db
      .select({ source: job.source, n: count() })
      .from(job)
      .where(and(inHunt, inArray(job.status, ["new", "shortlisted"]), sql`not exists (select 1 from ${application} where ${application.jobId} = "job"."id")`))
      .groupBy(job.source),
  ]);
  return { rows, total: total?.n ?? 0, sources };
}

/** Every hunt, oldest first, with how many are at each step. */
export async function loadHunts() {
  await connection();
  const [hunts, first] = await Promise.all([db.select().from(jobHunt).orderBy(asc(jobHunt.createdAt)), firstHuntId(db)]);
  return Promise.all(
    hunts.map(async (h) => {
      const ref = { id: h.id, first: h.id === first };
      const [apps, find, [searches]] = await Promise.all([
        loadJobSearchApplications(ref),
        loadJobsToReview({ hunt: ref, limit: 1 }),
        db.select({ n: count() }).from(search).where(h.id === first ? sql`${search.huntId} = ${h.id} or ${search.huntId} is null` : eq(search.huntId, h.id)),
      ]);
      const steps: Record<JobStep | "find", number> = { find: find.total, send: 0, waiting: 0, talking: 0, closed: 0 };
      for (const a of apps) steps[a.step]++;
      return { ...h, first: ref.first, steps, searches: searches?.n ?? 0 };
    }),
  );
}

/** One hunt, its searches, and the apply switches (shared by every hunt). */
export async function loadHunt(id: string) {
  await connection();
  const [[h], first] = await Promise.all([db.select().from(jobHunt).where(eq(jobHunt.id, id)), firstHuntId(db)]);
  if (!h) return null;
  const isFirst = h.id === first;
  const [searches, settings, hunts] = await Promise.all([
    db
      .select({ id: search.id, name: search.name, source: search.source, enabled: search.enabled, autoApply: search.autoApply, minScore: search.minScore, lastRunAt: search.lastRunAt, lastError: search.lastError, huntId: search.huntId })
      .from(search)
      .where(isFirst ? sql`${search.huntId} = ${h.id} or ${search.huntId} is null` : eq(search.huntId, h.id))
      .orderBy(desc(search.enabled), search.name),
    getApplySettings(db),
    db.select({ id: jobHunt.id, name: jobHunt.name }).from(jobHunt).orderBy(asc(jobHunt.createdAt)),
  ]);
  return { hunt: h, ref: { id: h.id, first: isFirst } as HuntRef, searches, settings, hunts };
}

/** The funnel and rates for one hunt (the dashboard's, over its jobs only). */
export async function loadHuntMetrics(hunt: HuntRef) {
  await connection();
  const inHunt = jobInHunt(hunt.id, hunt.first);
  const [jobs, applications, settings] = await Promise.all([
    db
      .select({ id: job.id, source: job.source, applyMethod: job.applyMethod, matchScore: job.matchScore, minScore: sql<number>`coalesce(${search.minScore}, 60)`.mapWith(Number) })
      .from(job)
      .leftJoin(search, eq(search.id, job.searchId))
      .where(inHunt),
    db
      .select({ id: application.id, jobId: application.jobId, status: application.status, submittedAt: application.submittedAt, cv: cvVersion.kind })
      .from(application)
      .innerJoin(job, eq(job.id, application.jobId))
      .leftJoin(cvVersion, eq(cvVersion.id, application.cvVersionId))
      .where(inHunt),
    getApplySettings(db),
  ]);
  const ids = applications.map((a) => a.id);
  const events = ids.length
    ? await db.select({ applicationId: applicationEvent.applicationId, type: applicationEvent.type, at: applicationEvent.at }).from(applicationEvent).where(inArray(applicationEvent.applicationId, ids))
    : [];
  return { metrics: computeMetrics({ jobs, applications, events }), cap: settings.dailyCap.linkedin ?? 0 };
}
