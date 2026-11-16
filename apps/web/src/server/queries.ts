import "server-only";
import { computeMetrics, Profile, type ProfileInput } from "@jf/core";
import {
  activity,
  application,
  applicationEvent,
  applyAttempt,
  cvVersion,
  getApplySettings,
  getLlmConfig,
  job,
  listPhones,
  llmCall,
  mailMessage,
  pendingQuestion,
  profile,
  search,
  hasMasterKey,
  secretStatus,
  type applicationStatus,
  unconfirmedSubmit,
} from "@jf/db";
import { attemptsToday, readSessionInfo } from "@jf/apply";
import { awaitingApplyCheck, awaitingDescription, pausedSources } from "@jf/discovery";
import { getMailSync } from "@jf/mail";
import { and, count, desc, eq, getTableColumns, gte, ilike, inArray, ne, or, sql } from "drizzle-orm";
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
    db
      .select({
        n: count(),
        toReview: sql<number>`count(*) filter (where ${job.status} = 'new')`.mapWith(Number),
        pending: sql<number>`count(*) filter (where ${job.requirements} is null and ${job.analyzeAttempts} < 3 and ${job.status} <> 'closed')`.mapWith(Number),
      })
      .from(job),
    db.select({ n: count() }).from(cvVersion).where(eq(cvVersion.kind, "tailored")),
    db.select({ n: count() }).from(application).where(eq(application.status, "submitted")),
    getApplySettings(db),
  ]);
  return {
    jobs: jobs?.n ?? 0,
    toReview: jobs?.toReview ?? 0,
    pending: jobs?.pending ?? 0,
    tailored: cvs?.n ?? 0,
    submitted: apps?.n ?? 0,
    settings,
  };
}

export const ACTIVITY_FILTERS = ["all", "problems"] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number];

/**
 * The latest lines of the worker's activity, newest first: everything, or only
 * warnings and errors; optionally lines containing `q`, or about one application.
 */
export async function loadActivity(opts: { filter: ActivityFilter; q?: string; applicationId?: string; limit?: number }) {
  await connection();
  const rows = await db
    .select({
      ...getTableColumns(activity),
      company: job.company,
      title: job.title,
    })
    .from(activity)
    .leftJoin(job, eq(job.id, activity.jobId))
    .where(
      and(
        opts.filter === "problems" ? ne(activity.level, "info") : undefined,
        opts.q ? ilike(activity.message, `%${opts.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`) : undefined,
        opts.applicationId ? eq(activity.applicationId, opts.applicationId) : undefined,
      ),
    )
    .orderBy(desc(activity.at))
    .limit(opts.limit ?? 300);
  const [problems] = await db
    .select({ n: count() })
    .from(activity)
    .where(and(ne(activity.level, "info"), gte(activity.at, sql`now() - interval '24 hours'`)));
  return { rows, problemsToday: problems?.n ?? 0 };
}

/**
 * How many items wait at each step of the path from search to reply, for the dashboard's
 * Pipeline card. Same conditions the worker uses to pick up work.
 */
export async function loadPipeline() {
  await connection();
  const n = (q: ReturnType<typeof sql>) => sql<number>`(${q})`.mapWith(Number);
  const open = sql`${job.status} not in ('closed', 'skipped')`;
  const [[row], settings, today, todayOther] = await Promise.all([
    db
      .select({
        nextSearch: sql<Date | null>`(select min(coalesce(${search.lastRunAt}, now()) + make_interval(hours => ${search.intervalHours})) from ${search} where ${search.enabled})`.mapWith(
          (v) => (v ? new Date(v) : null),
        ),
        toFetch: n(sql`select count(*) from ${job} where ${or(awaitingDescription(), awaitingApplyCheck())}`),
        toScore: n(sql`select count(*) from ${job} where ${job.requirements} is null and ${job.description} <> '' and ${job.analyzeAttempts} < 3 and ${open}`),
        toQueue: n(sql`select count(*) from ${job} join ${search} on ${search.id} = ${job.searchId}
          where ${search.autoApply} and ${job.matchScore} >= ${search.minScore} and ${open}
          and not exists (select 1 from ${application} where ${application.jobId} = ${job.id})`),
        queued: n(sql`select count(*) from ${application} where ${application.status} in ('queued', 'in_progress')`),
        retrying: n(sql`select count(*) from ${application} where ${application.status} = 'failed' and ${application.attempts} < 3`),
        needsYou: n(sql`select count(*) from ${application} where ${application.status} in ('needs_attention', 'external')`),
        questions: n(sql`select count(*) from ${pendingQuestion}`),
        waitingReply: n(sql`select count(*) from ${application} where ${application.status} = 'submitted'
          and not exists (select 1 from ${applicationEvent} where ${applicationEvent.applicationId} = ${application.id}
            and ${applicationEvent.type} in ('response', 'assessment', 'interview', 'offer', 'rejected', 'ghosted'))`),
        toSort: n(sql`select count(*) from ${mailMessage} where ${mailMessage.state} = 'unmatched'`),
      })
      .from(sql`(select 1) as one`),
    getApplySettings(db),
    attemptsToday(db, "linkedin"),
    attemptsToday(db, "sites"),
  ]);
  return { ...row!, settings, today, todayOther };
}

/** The funnel and rates for the dashboard: every job, application and event, computed in memory. */
export async function loadMetrics() {
  await connection();
  const [jobs, applications, events, settings] = await Promise.all([
    db
      .select({
        id: job.id,
        source: job.source,
        applyMethod: job.applyMethod,
        matchScore: job.matchScore,
        minScore: sql<number>`coalesce(${search.minScore}, 60)`.mapWith(Number),
      })
      .from(job)
      .leftJoin(search, eq(search.id, job.searchId)),
    db
      .select({ id: application.id, jobId: application.jobId, status: application.status, submittedAt: application.submittedAt, cv: cvVersion.kind })
      .from(application)
      .leftJoin(cvVersion, eq(cvVersion.id, application.cvVersionId)),
    db.select({ applicationId: applicationEvent.applicationId, type: applicationEvent.type, at: applicationEvent.at }).from(applicationEvent),
    getApplySettings(db),
  ]);
  return { metrics: computeMetrics({ jobs, applications, events }), cap: settings.dailyCap.linkedin ?? 0 };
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

/** The same, per step (what the calls were for); calls from before steps were recorded count under their task. */
export async function loadLlmUsageBySteps(days = 7) {
  await connection();
  const since = new Date(Date.now() - days * 86_400_000);
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const step = sql<string>`coalesce(${llmCall.step}, 'task:' || ${llmCall.task})`;
  return db
    .select({
      step,
      calls: count(),
      today: sql<number>`count(*) filter (where ${llmCall.at} >= ${dayStart.toISOString()}::timestamptz)`.mapWith(Number),
      failures: sql<number>`count(*) filter (where not ${llmCall.ok})`.mapWith(Number),
      tokens: sql<number>`coalesce(sum(${llmCall.inputTokens}), 0) + coalesce(sum(${llmCall.outputTokens}), 0)`.mapWith(Number),
      costUsd: sql<number>`coalesce(sum(${llmCall.costUsd}) filter (where not ${llmCall.costIsNominal}), 0)`.mapWith(Number),
      nominalUsd: sql<number>`coalesce(sum(${llmCall.costUsd}) filter (where ${llmCall.costIsNominal}), 0)`.mapWith(Number),
      avgLatencyMs: sql<number>`coalesce(avg(${llmCall.latencyMs}) filter (where ${llmCall.ok}), 0)`.mapWith(Number),
      /** Which models answered, most used first. */
      models: sql<string[]>`array_agg(distinct ${llmCall.model}) filter (where ${llmCall.ok})`,
    })
    .from(llmCall)
    .where(gte(llmCall.at, since))
    .groupBy(step)
    .orderBy(desc(sql`coalesce(sum(${llmCall.costUsd}), 0)`), desc(count()));
}

export async function loadSearches() {
  await connection();
  return db
    .select({
      ...getTableColumns(search),
      /** LinkedIn jobs still waiting for their description (the worker fetches them one at a time). */
      waiting: sql<number>`(select count(*) from ${job} where ${awaitingDescription(search.id)})`.mapWith(Number),
    })
    .from(search)
    .orderBy(desc(search.createdAt));
}

/** Sources refusing requests right now (429), with when they'll be tried again. */
export async function loadPausedSources() {
  await connection();
  return pausedSources(db);
}

export async function loadSearch(id: string) {
  await connection();
  const [row] = await db.select().from(search).where(eq(search.id, id));
  return row ?? null;
}

export const JOB_TABS = ["new", "unfetched", "unchecked", "shortlisted", "applied", "skipped", "all"] as const;
export type JobTab = (typeof JOB_TABS)[number];

export async function loadJobs(tab: JobTab) {
  await connection();
  const rows = await db
    .select({
      id: job.id,
      title: job.title,
      company: job.company,
      location: job.location,
      remote: job.remote,
      engagement: job.engagement,
      pay: job.pay,
      source: job.source,
      url: job.url,
      status: job.status,
      matchScore: job.matchScore,
      applyMethod: job.applyMethod,
      analyzed: sql<boolean>`${job.requirements} is not null`,
      analyzeAttempts: job.analyzeAttempts,
      postedAt: job.postedAt,
      discoveredAt: job.discoveredAt,
      cvs: sql<number>`(select count(*) from ${cvVersion} where ${cvVersion.jobId} = ${job.id})`.mapWith(Number),
    })
    .from(job)
    .where(
      tab === "all" ? undefined : tab === "unfetched" ? awaitingDescription() : tab === "unchecked" ? awaitingApplyCheck() : eq(job.status, tab),
    )
    .orderBy(sql`${job.matchScore} desc nulls last`, desc(job.discoveredAt))
    .limit(300);
  const counts = await db.select({ status: job.status, n: count() }).from(job).groupBy(job.status);
  const [unfetched] = await db.select({ n: count() }).from(job).where(awaitingDescription());
  const [unchecked] = await db.select({ n: count() }).from(job).where(awaitingApplyCheck());
  return {
    rows,
    counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) as Partial<Record<Exclude<JobTab, "unfetched" | "unchecked">, number>>,
    unfetched: unfetched?.n ?? 0,
    unchecked: unchecked?.n ?? 0,
  };
}

export async function loadJob(id: string) {
  await connection();
  const [row] = await db.select().from(job).where(eq(job.id, id));
  if (!row) return null;
  const cvs = await db
    .select({ id: cvVersion.id, createdAt: cvVersion.createdAt, model: cvVersion.model, issues: cvVersion.issues })
    .from(cvVersion)
    .where(eq(cvVersion.jobId, id))
    .orderBy(desc(cvVersion.createdAt));
  const [app] = await db.select().from(application).where(eq(application.jobId, id));
  return { job: row, cvs, application: app ?? null };
}

/** Apply settings, the LinkedIn login state and today's usage of each lane's daily cap. */
export async function loadApplyState() {
  await connection();
  const [settings, session, today, todaySites] = await Promise.all([getApplySettings(db), readSessionInfo(), attemptsToday(db), attemptsToday(db, "sites")]);
  return { settings, session, today, todaySites };
}

export const APPLICATION_TABS = ["attention", "queued", "submitted", "dry_run", "all"] as const;
export type ApplicationTab = (typeof APPLICATION_TABS)[number];
type AppStatus = (typeof applicationStatus.enumValues)[number];
const TAB_STATUSES: Record<Exclude<ApplicationTab, "all">, AppStatus[]> = {
  attention: ["needs_attention", "failed", "external"],
  queued: ["queued", "in_progress"],
  submitted: ["submitted"],
  dry_run: ["dry_run"],
};

export async function loadApplications(tab: ApplicationTab) {
  await connection();
  const rows = await db
    .select({
      id: application.id,
      status: application.status,
      error: application.error,
      dryRun: application.dryRun,
      attempts: application.attempts,
      lastAttemptAt: application.lastAttemptAt,
      submittedAt: application.submittedAt,
      createdAt: application.createdAt,
      jobId: job.id,
      title: job.title,
      company: job.company,
      matchScore: job.matchScore,
      url: job.url,
      applySystem: job.applySystem,
      level: application.level,
      /** The latest thing that happened after applying (received, interview, rejected…). */
      stage: sql<string | null>`(select ${applicationEvent.type}::text from ${applicationEvent} where ${applicationEvent.applicationId} = ${application.id} and ${applicationEvent.type} <> 'note' order by ${applicationEvent.at} desc limit 1)`,
    })
    .from(application)
    .innerJoin(job, eq(application.jobId, job.id))
    .where(tab === "all" ? undefined : inArray(application.status, TAB_STATUSES[tab]))
    .orderBy(desc(sql`coalesce(${application.lastAttemptAt}, ${application.createdAt})`))
    .limit(300);
  const counts = await db.select({ status: application.status, n: count() }).from(application).groupBy(application.status);
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, c.n])) as Partial<Record<AppStatus, number>>;
  const tabCounts = Object.fromEntries(
    APPLICATION_TABS.map((t) => [
      t,
      t === "all" ? counts.reduce((a, c) => a + c.n, 0) : TAB_STATUSES[t].reduce((a, s) => a + (byStatus[s] ?? 0), 0),
    ]),
  ) as Record<ApplicationTab, number>;
  return { rows, counts: tabCounts };
}

export async function loadApplication(id: string) {
  await connection();
  const [row] = await db
    .select({
      app: application,
      job: { id: job.id, title: job.title, company: job.company, url: job.url, matchScore: job.matchScore, applyUrl: job.applyUrl, applySystem: job.applySystem },
    })
    .from(application)
    .innerJoin(job, eq(application.jobId, job.id))
    .where(eq(application.id, id));
  return row ?? null;
}

/** Questions applications stopped on, most asked first. With `only`, just those questions. */
export async function loadPendingQuestions(only?: string[]) {
  await connection();
  const [rows, waiting] = await Promise.all([
    db
      .select({
        id: pendingQuestion.id,
        key: pendingQuestion.key,
        question: pendingQuestion.question,
        kind: pendingQuestion.kind,
        options: pendingQuestion.options,
        timesAsked: pendingQuestion.timesAsked,
        jobTitle: job.title,
        company: job.company,
      })
      .from(pendingQuestion)
      .leftJoin(job, eq(pendingQuestion.lastJobId, job.id))
      .orderBy(desc(pendingQuestion.timesAsked), desc(pendingQuestion.lastSeenAt)),
    // The applications stopped on each question (keys as in dropStrayQuestions: lowercased, whitespace collapsed).
    db.execute<{ key: string; id: string; title: string; company: string }>(sql`
      select distinct trim(regexp_replace(lower(m), '\\s+', ' ', 'g')) as key, a.id, j.title, j.company
      from ${application} a join ${job} j on j.id = a.job_id, jsonb_array_elements_text(coalesce(a.missing, '[]'::jsonb)) m
      where a.status = 'needs_attention'`),
  ]);
  const byKey = new Map<string, { id: string; title: string; company: string }[]>();
  for (const w of waiting) byKey.set(w.key, [...(byKey.get(w.key) ?? []), { id: w.id, title: w.title, company: w.company }]);
  const out = rows.map(({ key, ...r }) => ({ ...r, key, applications: byKey.get(key) ?? [] }));
  if (!only) return out.map(({ key: _key, ...r }) => r);
  const wanted = new Set(only.map((q) => q.toLowerCase().replace(/\s+/g, " ").trim()));
  return out.filter((r) => wanted.has(r.key)).map(({ key: _key, ...r }) => r);
}

/** Everything that happened to an application, oldest first, with the email each came from. */
export async function loadTimeline(applicationId: string) {
  await connection();
  return db
    .select({
      id: applicationEvent.id,
      type: applicationEvent.type,
      note: applicationEvent.note,
      at: applicationEvent.at,
      source: applicationEvent.source,
      fromName: mailMessage.fromName,
      fromAddress: mailMessage.fromAddress,
      excerpt: mailMessage.excerpt,
      messageId: mailMessage.messageId,
    })
    .from(applicationEvent)
    .leftJoin(mailMessage, eq(applicationEvent.mailId, mailMessage.id))
    .where(eq(applicationEvent.applicationId, applicationId))
    .orderBy(applicationEvent.at);
}

/** Job emails that couldn't be matched to an application, plus the applications to pick from. */
export async function loadUnmatchedMail() {
  await connection();
  const [mails, apps] = await Promise.all([
    db.select().from(mailMessage).where(eq(mailMessage.state, "unmatched")).orderBy(desc(mailMessage.receivedAt)).limit(50),
    db
      .select({ id: application.id, company: job.company, title: job.title, unconfirmed: sql<boolean>`${unconfirmedSubmit()}` })
      .from(application)
      .innerJoin(job, eq(application.jobId, job.id))
      .where(or(eq(application.status, "submitted"), unconfirmedSubmit()))
      // Unconfirmed first: an unplaced "we got your application" is most likely about one of them.
      .orderBy(sql`${unconfirmedSubmit()} desc`, sql`coalesce(${application.submittedAt}, ${application.lastAttemptAt}) desc`),
  ]);
  return { mails, apps };
}

/** Whether the inbox is being watched, and what it has found. */
export async function loadMailStatus() {
  await connection();
  const [sync, counts] = await Promise.all([
    getMailSync(db),
    db.select({ state: mailMessage.state, n: count() }).from(mailMessage).groupBy(mailMessage.state),
  ]);
  return {
    configured: !!process.env.GMAIL_USER && !!process.env.GMAIL_APP_PASSWORD,
    user: process.env.GMAIL_USER ?? null,
    sync,
    counts: Object.fromEntries(counts.map((c) => [c.state, c.n])) as Partial<Record<"matched" | "unmatched" | "ignored", number>>,
  };
}

/** Paired phones; one that answered a ping in the last couple of minutes is connected now. */
export async function loadPhones() {
  await connection();
  const now = Date.now();
  return (await listPhones(db)).map((p) => ({ ...p, connected: !!p.lastSeenAt && now - p.lastSeenAt.getTime() < 150_000 }));
}

/** Live numbers for the How it works diagram: the pipeline's, plus where every application is and what replies said. */
export async function loadFlow() {
  await connection();
  const n = (q: ReturnType<typeof sql>) => sql<number>`(${q})`.mapWith(Number);
  const [pipeline, [row], statuses, kinds, events] = await Promise.all([
    loadPipeline(),
    db
      .select({
        searches: n(sql`select count(*) from ${search} where ${search.enabled}`),
        belowMin: n(sql`select count(*) from ${job} join ${search} on ${search.id} = ${job.searchId}
          where ${job.matchScore} < ${search.minScore} and ${job.source} <> 'freelancer'`),
        bidsWaiting: n(sql`select count(*) from ${application} join ${job} on ${job.id} = ${application.jobId}
          where ${job.source} = 'freelancer' and ${application.status} in ('queued', 'in_progress')`),
      })
      .from(sql`(select 1) as one`),
    db.select({ status: application.status, n: count() }).from(application).groupBy(application.status),
    db
      .select({ kind: sql<string>`${application.handoff}->>'kind'`, n: count() })
      .from(application)
      .where(sql`${application.handoff}->>'state' in ('waiting', 'requested', 'open')`)
      .groupBy(sql`${application.handoff}->>'kind'`),
    db
      .select({ type: applicationEvent.type, n: sql<number>`count(distinct ${applicationEvent.applicationId})`.mapWith(Number) })
      .from(applicationEvent)
      .groupBy(applicationEvent.type),
  ]);
  return {
    pipeline,
    ...row!,
    status: Object.fromEntries(statuses.map((s) => [s.status, s.n])) as Partial<Record<(typeof applicationStatus.enumValues)[number], number>>,
    waiting: Object.fromEntries(kinds.map((k) => [k.kind, k.n])) as Record<string, number>,
    replies: Object.fromEntries(events.map((e) => [e.type, e.n])) as Record<string, number>,
  };
}
export type Flow = Awaited<ReturnType<typeof loadFlow>>;

/**
 * How each search has done, as plain lines for the search chat: jobs found, how they
 * match, where its applications ended up, how many went to senior roles, and what a
 * company replied, with a few recent titles.
 */
export async function loadSearchStats(): Promise<Map<string, string>> {
  await connection();
  const rows = await db.execute<{
    id: string;
    jobs: number;
    avg: number | null;
    matches: number;
    apps: number;
    sent: number;
    waiting: number;
    queued: number;
    senior: number;
    replied: number;
    rejected: number;
    titles: string | null;
    places: string | null;
  }>(sql`
    select s.id,
      (select count(*) from ${job} j where j.search_id = s.id)::int jobs,
      (select round(avg(j.match_score)) from ${job} j where j.search_id = s.id and j.match_score is not null)::int avg,
      (select count(*) from ${job} j where j.search_id = s.id and j.match_score >= s.min_score)::int matches,
      (select count(*) from ${application} a join ${job} j on j.id = a.job_id where j.search_id = s.id)::int apps,
      (select count(*) from ${application} a join ${job} j on j.id = a.job_id where j.search_id = s.id and a.status = 'submitted')::int sent,
      (select count(*) from ${application} a join ${job} j on j.id = a.job_id where j.search_id = s.id and a.status in ('needs_attention', 'external'))::int waiting,
      (select count(*) from ${application} a join ${job} j on j.id = a.job_id where j.search_id = s.id and a.status = 'queued')::int queued,
      (select count(*) from ${application} a join ${job} j on j.id = a.job_id where j.search_id = s.id
        and j.title ~* '\\m(senior|sr|staff|principal|lead|head|architect|manager)\\M')::int senior,
      (select count(distinct e.application_id) from ${applicationEvent} e join ${application} a on a.id = e.application_id join ${job} j on j.id = a.job_id
        where j.search_id = s.id and e.type in ('viewed', 'response', 'assessment', 'interview', 'offer'))::int replied,
      (select count(distinct e.application_id) from ${applicationEvent} e join ${application} a on a.id = e.application_id join ${job} j on j.id = a.job_id
        where j.search_id = s.id and e.type = 'rejected')::int rejected,
      (select string_agg(t, ' | ') from (select left(j.title, 60) t from ${job} j where j.search_id = s.id order by j.created_at desc limit 8) x) titles,
      (select string_agg(distinct p, ' | ') from (select coalesce(j.location, '?') p from ${job} j where j.search_id = s.id order by j.created_at desc limit 8) x) places
    from ${search} s`);
  return new Map(
    [...rows].map((r) => [
      r.id,
      [
        `${r.jobs} jobs found, average match ${r.avg ?? "n/a"}, ${r.matches} at or above its minimum.`,
        `${r.apps} applications: ${r.sent} sent, ${r.waiting} waiting on the user, ${r.queued} queued; ${r.senior} of them for senior/lead roles.`,
        `Replies: ${r.replied} positive (viewed, test, interview, offer), ${r.rejected} rejections.`,
        r.titles && `Recent titles: ${r.titles}.`,
        r.places && `Recent locations: ${r.places}.`,
      ]
        .filter(Boolean)
        .join(" "),
    ]),
  );
}

export const AUTOMATION_PERIODS = ["7", "30", "all"] as const;
export type AutomationPeriod = (typeof AUTOMATION_PERIODS)[number];

/**
 * How automatic applying really is, over the period: of every finished attempt (and
 * Freelancer.com bid), how many stopped on you and for what; the same per application,
 * per way of applying and per day; and the latest ones that needed you.
 */
export async function loadAutomation(period: AutomationPeriod) {
  await connection();
  const since = period === "all" ? undefined : gte(applyAttempt.at, sql`now() - make_interval(days => ${Number(period)})`);
  const helped = sql`${applyAttempt.help} is not null`;
  const way = sql<string>`case when ${applyAttempt.source} = 'freelancer' then 'freelancer' when ${applyAttempt.lane} = 'linkedin' or (${applyAttempt.lane} is null and ${applyAttempt.source} = 'linkedin') then 'linkedin' else 'sites' end`;
  const [[totals], byKind, byWay, perDay, recent, byLevel] = await Promise.all([
    db
      .select({
        attempts: count(),
        helped: sql<number>`count(*) filter (where ${helped})`.mapWith(Number),
        applications: sql<number>`count(distinct ${applyAttempt.applicationId})`.mapWith(Number),
        applicationsHelped: sql<number>`count(distinct ${applyAttempt.applicationId}) filter (where ${helped})`.mapWith(Number),
        sent: sql<number>`count(*) filter (where ${applyAttempt.outcome} in ('submitted', 'dry_run'))`.mapWith(Number),
      })
      .from(applyAttempt)
      .where(since),
    db
      .select({
        help: applyAttempt.help,
        n: count(),
        // A "did it go through?" the company's email answered later, without you.
        byEmail: sql<number>`count(*) filter (where ${application.handoff}->>'settledBy' = 'email')`.mapWith(Number),
      })
      .from(applyAttempt)
      .leftJoin(application, eq(application.id, applyAttempt.applicationId))
      .where(and(since, helped))
      .groupBy(applyAttempt.help)
      .orderBy(desc(count())),
    db
      .select({ way, attempts: count(), helped: sql<number>`count(*) filter (where ${helped})`.mapWith(Number) })
      .from(applyAttempt)
      .where(since)
      .groupBy(way)
      .orderBy(desc(count())),
    db
      .select({
        day: sql<string>`to_char(${applyAttempt.at}, 'YYYY-MM-DD')`,
        attempts: count(),
        helped: sql<number>`count(*) filter (where ${helped})`.mapWith(Number),
      })
      .from(applyAttempt)
      .where(and(since, gte(applyAttempt.at, sql`now() - interval '30 days'`)))
      .groupBy(sql`1`)
      .orderBy(sql`1`),
    db
      .select({
        id: applyAttempt.id,
        at: applyAttempt.at,
        help: applyAttempt.help,
        note: applyAttempt.note,
        applicationId: applyAttempt.applicationId,
        title: job.title,
        company: job.company,
      })
      .from(applyAttempt)
      .leftJoin(application, eq(application.id, applyAttempt.applicationId))
      .leftJoin(job, eq(job.id, application.jobId))
      .where(and(since, helped))
      .orderBy(desc(applyAttempt.at))
      .limit(25),
    db
      .select({ level: applyAttempt.level, attempts: count(), helped: sql<number>`count(*) filter (where ${helped})`.mapWith(Number) })
      .from(applyAttempt)
      .where(and(since, sql`${applyAttempt.level} is not null`))
      .groupBy(applyAttempt.level),
  ]);
  return {
    totals: totals ?? { attempts: 0, helped: 0, applications: 0, applicationsHelped: 0, sent: 0 },
    byKind: byKind.filter((r) => r.help).map((r) => ({ ...r, help: r.help! })),
    byWay,
    perDay,
    recent,
    byLevel: byLevel.map((r) => ({ ...r, level: r.level! })),
  };
}

/** Settings → Keys: where each key comes from and its last characters, never a value. */
export async function loadSecrets() {
  await connection();
  return { secrets: await secretStatus(db), canSave: hasMasterKey() };
}
