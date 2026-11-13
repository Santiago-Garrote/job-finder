import { writeFile } from "node:fs/promises";
import path from "node:path";
import { Profile } from "@jf/core";
import type { LlmProvider } from "@jf/core/llm";
import { renderCvPdf } from "@jf/cv";
import { application, confirmSubmitted, job, mailMessage, profile, search, setApplySettings, type Db, type Handoff } from "@jf/db";
import { and, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import type { Page } from "playwright";
import { answerFields, documentFor } from "./answer.ts";
import { clearSessionInfo, loadSiteSessions, openLinkedInBrowser } from "./browser.ts";
import { openCompanySite, resolveCompanySite } from "./company.ts";
import { cvForJob } from "./cv.ts";
import { emailApplication } from "./email.ts";
import { openJob, type EasyApplyOutcome, type EasyApplyResult } from "./easy-apply.ts";
import { handoffFor, UNCONFIRMED } from "./handoff.ts";
import { forgetAnsweredQuestions, recordPendingQuestions } from "./questions.ts";
import { dbRuleStore } from "./rules.ts";
import { applyRoute } from "./route.ts";
import { applicationDir } from "./storage.ts";

export interface ApplyOptions {
  dryRun: boolean;
  /** Applications by email: written but not sent. The same as `dryRun` when not given. */
  emailDryRun?: boolean;
  headless: boolean;
  log?: (message: string) => void;
}

export interface ApplyResult {
  applicationId: string;
  outcome: EasyApplyOutcome;
}

/** A run that hasn't finished within this long is considered crashed, not running. */
const STALE_MS = 15 * 60_000;

export async function loadProfile(db: Db) {
  const [row] = await db.select().from(profile).where(eq(profile.id, 1));
  const parsed = Profile.safeParse(row?.data);
  return parsed.success && row ? { profile: parsed.data, version: row.version } : null;
}

/** Whether another application is being filled right now (the browser profile allows one at a time). */
export async function applicationRunning(db: Db, exceptId?: string): Promise<boolean> {
  const since = new Date(Date.now() - STALE_MS).toISOString();
  const [row] = await db
    .select({ id: application.id })
    .from(application)
    .where(
      and(
        eq(application.status, "in_progress"),
        sql`${application.lastAttemptAt} > ${since}::timestamptz`,
        exceptId ? ne(application.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Apply to one job and record what happened. LinkedIn: Easy Apply, or the company's site
 * its Apply button leads to. Anywhere else: how the posting says to apply (route.ts): its
 * application page, or an email with the tailored CV. With `dryRun` everything is filled
 * in (or written) but not sent.
 */
export async function applyToJob(db: Db, llm: LlmProvider, jobId: string, opts: ApplyOptions): Promise<ApplyResult> {
  const log = opts.log ?? (() => {});
  const [j] = await db.select().from(job).where(eq(job.id, jobId));
  if (!j) throw new Error("That job no longer exists.");
  if (j.source === "freelancer") throw new Error("Freelancer.com projects are bid on, not applied to (Settings → Freelancer.com bids).");
  if (!j.description) throw new Error("Fetch this job's description first.");
  const p = await loadProfile(db);
  if (!p) throw new Error("Save your profile first.");

  const [existing] = await db.select().from(application).where(eq(application.jobId, jobId));
  if (existing?.status === "submitted") throw new Error("Already applied to this job.");
  if (await applicationRunning(db, existing?.id)) throw new Error("Another application is being filled right now; try again in a minute.");

  const now = new Date();
  const [app] = existing
    ? await db
        .update(application)
        .set({ status: "in_progress", attempts: sql`${application.attempts} + 1`, error: null, lastAttemptAt: now, dryRun: opts.dryRun, retryNow: false })
        .where(eq(application.id, existing.id))
        .returning()
    : await db.insert(application).values({ jobId, status: "in_progress", attempts: 1, lastAttemptAt: now, dryRun: opts.dryRun }).returning();
  const appId = app!.id;

  const finish = async (outcome: EasyApplyOutcome, extra: Partial<typeof application.$inferInsert> = {}) => {
    const reason = "reason" in outcome ? outcome.reason : null;
    const status =
      outcome.status === "logged_out"
        ? "queued"
        : outcome.status === "blocked"
          ? "needs_attention"
          : outcome.status;
    await db
      .update(application)
      .set({
        status,
        error: outcome.status === "logged_out" ? "Your LinkedIn login expired. Run `pnpm linkedin:login`, then retry." : reason,
        lastAttemptAt: new Date(),
        submittedAt: outcome.status === "submitted" ? new Date() : undefined,
        missing: outcome.status === "needs_attention" && outcome.questions?.length ? outcome.questions.map((q) => q.question) : null,
        handoff: handoffFor(outcome, j),
        ...extra,
      })
      .where(eq(application.id, appId));
    if (outcome.status === "submitted" || (outcome.status === "cancelled" && /already applied/i.test(outcome.reason))) {
      await db.update(job).set({ status: "applied" }).where(eq(job.id, jobId));
    }
    if (outcome.status === "cancelled" && /no longer accepts/i.test(outcome.reason)) {
      await db.update(job).set({ status: "closed" }).where(eq(job.id, jobId));
    }
    if (outcome.status === "needs_attention" && outcome.questions?.length) await recordPendingQuestions(db, outcome.questions, jobId);
    if (outcome.status !== "logged_out") await forgetAnsweredQuestions(db, existing?.missing, outcome.status === "needs_attention" ? outcome.questions : []);
    // The company's email can beat the page: one matched to this application since this attempt began settles it now.
    if (outcome.status === "needs_attention" && UNCONFIRMED.test(outcome.reason)) {
      const [mail] = await db
        .select({ id: mailMessage.id })
        .from(mailMessage)
        .where(and(eq(mailMessage.applicationId, appId), gte(mailMessage.receivedAt, now)))
        .limit(1);
      if (mail && (await confirmSubmitted(db, appId, "email"))) log("  → the company's email already confirmed it: sent");
    }
    if (outcome.status === "logged_out") await clearSessionInfo();
    // A security check means LinkedIn is suspicious: stop all automatic applying until you look.
    if (outcome.status === "blocked") await setApplySettings(db, { enabled: false });
    return { applicationId: appId, outcome };
  };

  // Assisted mode leaves the browser open on the half-filled form (only when it's visible).
  let keepOpen = false;
  try {
    const dir = await applicationDir(appId);
    // Outside LinkedIn: how this posting wants applications.
    const route = j.source === "linkedin" ? null : await applyRoute(db, llm, j);
    if (route?.method === "none") {
      return await finish({
        status: "external",
        reason: `The posting doesn't say how to apply${route.instructions ? ` (${route.instructions})` : ""}; apply yourself from ${j.url}`,
      });
    }
    if (route?.method === "email" && route.email) {
      log(`It applies by email, to ${route.email}`);
      const cv = await cvForJob(db, llm, j, p, log);
      const cvPath = path.join(dir, `${p.profile.basics.name} - CV.pdf`);
      await writeFile(cvPath, await renderCvPdf(cv.document, { lang: cv.lang }));
      const dryRun = opts.emailDryRun ?? opts.dryRun;
      const r = await emailApplication(db, llm, { job: j, profile: p.profile, route: { ...route, method: "email", email: route.email }, appId, cvPath, dryRun, log });
      return await finish(r.outcome, { cvVersionId: cv.id, email: r.email, dryRun });
    }
    const context = await openLinkedInBrowser({ headless: opts.headless });
    // Sign-ins you made on company sites in a handoff window.
    await loadSiteSessions(context);
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      if (route?.method === "site" && route.url) {
        log(`It applies on ${route.url}`);
        const r = await fillCompanySite(db, llm, page, route.url, { job: j, profile: p, appId, dir, dryRun: opts.dryRun, log });
        keepOpen = r.outcome.status === "needs_attention" && !!r.outcome.keepOpen && !opts.headless;
        return await finish(r.outcome, { answers: r.answers, artifacts: { screenshots: r.screenshots } });
      }
      // Check for Easy Apply first, so a posting that can't be applied to costs no AI call.
      const opened = await openJob(page, { url: j.url, dir, log });
      // What the logged-in page shows is authoritative; correct the label from the public page.
      const seen = opened.done ? (opened.done.outcome.status === "external" ? "offsite" : null) : "easy_apply";
      if (seen && seen !== j.applyMethod) await db.update(job).set({ applyMethod: seen }).where(eq(job.id, jobId));

      if (opened.done?.outcome.status === "external") {
        const r = await applyOnCompanySite(db, llm, page, { job: j, profile: p, appId, dir, dryRun: opts.dryRun, log });
        const shots = [...opened.done.screenshots, ...r.screenshots];
        keepOpen = r.outcome.status === "needs_attention" && !!r.outcome.keepOpen && !opts.headless;
        return await finish(r.outcome, { answers: r.answers, artifacts: { screenshots: shots } });
      }
      if (opened.done) {
        return await finish(opened.done.outcome, { answers: opened.done.answers, artifacts: { screenshots: opened.done.screenshots } });
      }

      const cv = await cvForJob(db, llm, j, p, log);
      const cvPath = path.join(dir, `${p.profile.basics.name} - CV.pdf`);
      await writeFile(cvPath, await renderCvPdf(cv.document, { lang: cv.lang }));
      await db.update(application).set({ cvVersionId: cv.id }).where(eq(application.id, appId));

      const r = await opened.fill({
        cvPath,
        dryRun: opts.dryRun,
        answer: (fields) => answerFields(fields, { profile: p.profile, llm, job: j }),
        document: (question) => documentFor(question, p.profile),
      });
      return await finish(r.outcome, { answers: r.answers, artifacts: { screenshots: r.screenshots } });
    } finally {
      // Assisted: you finish the form in the open window (close it when done; the next
      // application waits for the browser profile to be free).
      if (!keepOpen) await context.close().catch(() => {});
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // Out of automatic retries: it's yours to finish.
    const handoff: Handoff | null =
      app!.attempts >= MAX_ATTEMPTS
        ? { kind: "finish", url: j.applyUrl ?? j.url, note: `It failed ${app!.attempts} times: ${message.split("\n")[0]}`, state: "waiting", at: new Date().toISOString() }
        : null;
    await db.update(application).set({ status: "failed", error: message.slice(0, 2000), lastAttemptAt: new Date(), handoff }).where(eq(application.id, appId));
    throw e;
  }
}

/** Local midnight, for "today" in daily caps. */
const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

/**
 * Attempts (real or dry run) started today. LinkedIn's count every one, since each opens
 * LinkedIn; "other" is everything applied to outside LinkedIn (company sites, emails).
 */
export async function attemptsToday(db: Db, which: "linkedin" | "other" = "linkedin"): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(application)
    .innerJoin(job, eq(application.jobId, job.id))
    .where(
      and(
        which === "linkedin" ? eq(job.source, "linkedin") : sql`${job.source} not in ('linkedin', 'freelancer')`,
        gte(application.lastAttemptAt, startOfToday()),
        ne(application.status, "queued"),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Queue jobs from auto-apply searches (any source but Freelancer.com, which is bid on) that
 * score at least the search's minimum and haven't been applied to, skipped or queued already.
 */
export async function queueMatches(db: Db): Promise<number> {
  const rows = await db
    .select({ id: job.id })
    .from(job)
    .innerJoin(search, eq(job.searchId, search.id))
    .where(
      and(
        eq(search.autoApply, true),
        ne(job.source, "freelancer"),
        inArray(job.status, ["new", "shortlisted"]),
        // Company sites are applied to too, except systems that need an account per company.
        sql`coalesce(${job.applySystem}, '') not in ('workday', 'taleo', 'successfactors', 'icims')`,
        sql`${job.description} <> ''`,
        sql`${job.matchScore} >= ${search.minScore}`,
        // A posting that names no requirements scores 100% without saying anything; don't auto-apply on that.
        sql`jsonb_array_length(coalesce(${job.requirements}->'mustHave', '[]'::jsonb)) + jsonb_array_length(coalesce(${job.requirements}->'niceToHave', '[]'::jsonb)) > 0`,
        sql`not exists (select 1 from ${application} where ${application.jobId} = ${job.id})`,
      ),
    );
  if (!rows.length) return 0;
  const inserted = await db
    .insert(application)
    .values(rows.map((r) => ({ jobId: r.id })))
    .onConflictDoNothing()
    .returning({ id: application.id });
  return inserted.length;
}

/** Attempts before a failing application stops being retried by itself. */
export const MAX_ATTEMPTS = 3;

/**
 * Put stopped applications back in the queue when they can move on without you:
 * - failed: retried after 30 min × attempts so far, up to MAX_ATTEMPTS
 * - in_progress for longer than a run takes: the worker stopped mid-way
 * - dry runs, once dry run is off: they were only checked, now send them
 * - "apply on the company site" stops whose site was never resolved: always the ones
 *   from before company sites were applied to (they have no error), otherwise up to
 *   MAX_ATTEMPTS
 * Not: needs you (a question, captcha or account; answering questions re-queues by
 * itself), sent, or cancelled. Freelancer.com bids have their own (requeueBids).
 */
export async function requeueStopped(db: Db, opts: { dryRun: boolean }): Promise<number> {
  const stale = new Date(Date.now() - STALE_MS).toISOString();
  const rows = await db
    .update(application)
    .set({ status: "queued", error: null, handoff: null })
    .where(
      sql`${application.id} in (
        select a.id from ${application} a join ${job} j on j.id = a.job_id
        where j.source <> 'freelancer' and ((a.status = 'failed' and a.attempts < ${MAX_ATTEMPTS}
               and a.last_attempt_at < now() - make_interval(mins => 30 * a.attempts))
           or (a.status = 'in_progress' and a.last_attempt_at < ${stale}::timestamptz)
           or (a.status = 'dry_run' and ${!opts.dryRun})
           or (a.status = 'external' and j.apply_system is null and (a.error is null or a.attempts < ${MAX_ATTEMPTS})))
      )`,
    )
    .returning({ id: application.id });
  return rows.length;
}

/**
 * The queued application to try next: ones you asked to run again first, then the best
 * match. With `retryOnly`, just the ones you asked for (auto-apply is off). `linkedin` /
 * `others` false leave out LinkedIn's or everyone else's (their daily limit is reached).
 */
export async function nextQueued(db: Db, opts: { retryOnly?: boolean; linkedin?: boolean; others?: boolean } = {}) {
  const linkedin = opts.linkedin ?? true;
  const others = opts.others ?? true;
  if (!linkedin && !others) return null;
  const [row] = await db
    .select({ id: application.id, jobId: application.jobId, title: job.title, company: job.company, source: job.source, retryNow: application.retryNow })
    .from(application)
    .innerJoin(job, eq(application.jobId, job.id))
    .where(
      and(
        eq(application.status, "queued"),
        ne(job.source, "freelancer"),
        linkedin ? undefined : ne(job.source, "linkedin"),
        others ? undefined : eq(job.source, "linkedin"),
        opts.retryOnly ? eq(application.retryNow, true) : undefined,
      ),
    )
    .orderBy(desc(application.retryNow), sql`${job.matchScore} desc nulls last`, application.createdAt)
    .limit(1);
  return row ?? null;
}

type CompanyContext = { job: typeof job.$inferSelect; profile: { profile: Profile; version: number }; appId: string; dir: string; dryRun: boolean; log: (m: string) => void };

/**
 * A LinkedIn posting that applies on the company's site: follow LinkedIn's Apply button,
 * record where it leads and which hiring system that is, stop before any AI cost if it
 * needs an account or shows a captcha, then go through the site (learned/built-in rules,
 * the generic flow, the AI navigator) with the tailored CV.
 */
async function applyOnCompanySite(
  db: Db,
  llm: LlmProvider,
  page: Page,
  ctx: CompanyContext,
): Promise<EasyApplyResult> {
  const site = await resolveCompanySite(page, ctx.log);
  if (!site) {
    return {
      outcome: { status: "external", reason: "Couldn't follow LinkedIn's Apply button to the company's site; apply from the posting yourself." },
      answers: [],
      screenshots: [],
    };
  }
  return fillCompanySite(db, llm, site.page, site.url, ctx);
}

/** A company's application page: record which hiring system it is, then go through it with the tailored CV. */
async function fillCompanySite(db: Db, llm: LlmProvider, page: Page, url: string, ctx: CompanyContext): Promise<EasyApplyResult> {
  const { job: j, profile: p, log } = ctx;
  const opened = await openCompanySite(page, { url, dir: ctx.dir, log, store: dbRuleStore(db) });
  await db.update(job).set({ applyMethod: "offsite", applyUrl: url, applySystem: opened.system }).where(eq(job.id, j.id));
  if (opened.done) return opened.done;

  const cv = await cvForJob(db, llm, j, p, log);
  const cvPath = path.join(ctx.dir, `${p.profile.basics.name} - CV.pdf`);
  await writeFile(cvPath, await renderCvPdf(cv.document, { lang: cv.lang }));
  await db.update(application).set({ cvVersionId: cv.id }).where(eq(application.id, ctx.appId));
  return opened.fill({
    cvPath,
    dryRun: ctx.dryRun,
    llm,
    answer: (fields) => answerFields(fields, { profile: p.profile, llm, job: j }),
    document: (question) => documentFor(question, p.profile),
  });
}
