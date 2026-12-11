import { createHash } from "node:crypto";
import { extractNumbers, HOURS_PER, Profile, unbackedClaims } from "@jf/core";
import type { LlmProvider } from "@jf/core/llm";
import { application, huntActive, job, profile, recordAttempt, search, setting, type Bid, type Db } from "@jf/db";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { facts } from "./answer.ts";

/**
 * Bidding on Freelancer.com projects. For each project from an auto-apply search, the AI
 * reads the brief, the budget and (with a token) the client, and decides: bid or skip,
 * the hours the work really takes, the price within the client's range, the days, and a
 * proposal from your real experience. Fixed limits it can't override: the bid must earn
 * at least the search's minimum pay per hour of its own estimate, stay inside the budget,
 * claim nothing your profile can't back (decideBid), and respect the daily cap and dry
 * run (see the worker).
 *
 * The token is a Personal Access Token (accounts.freelancer.com/settings/develop) in
 * FREELANCER_TOKEN; it lasts 30 days.
 */
const API = "https://www.freelancer.com/api";
/** Freelancer.com's limits on a proposal's length. */
const PROPOSAL_MIN = 100;
const PROPOSAL_MAX = 1500;
/** A project older than this has had its pick of bids; not worth one now. */
const FRESH_DAYS = 3;
export const TOKEN_DAYS = 30;

export const freelancerToken = () => process.env.FREELANCER_TOKEN?.trim() || null;

/** The token was refused: nothing more can be bid until you renew it. */
export class FreelancerAuthError extends Error {}

/**
 * One API call. A public read (no `auth`) still sends the token, which shows more of the
 * client, but goes again without it if the token is refused: judging a project in dry run
 * must not stop because the token expired.
 */
async function api<T>(path: string, init: { method?: "GET" | "POST"; body?: unknown; auth?: boolean } = {}, anonymous = false): Promise<T> {
  const token = anonymous ? null : freelancerToken();
  if (init.auth && !token) throw new FreelancerAuthError("FREELANCER_TOKEN isn't set.");
  try {
    return await call<T>(path, init, token);
  } catch (e) {
    if (e instanceof FreelancerAuthError && token && !init.auth) return api<T>(path, init, true);
    throw e;
  }
}

async function call<T>(path: string, init: { method?: "GET" | "POST"; body?: unknown }, token: string | null): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      ...(token ? { "Freelancer-OAuth-V1": token } : {}),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await res.json().catch(() => null)) as { status?: string; message?: string; error_code?: string; result?: T } | null;
  if (res.status === 401 || /AUTH|TOKEN/i.test(json?.error_code ?? "")) {
    throw new FreelancerAuthError(`Freelancer.com refused the token: ${json?.message ?? res.status}`);
  }
  if (!res.ok || json?.status !== "success") throw new Error(`Freelancer.com: ${json?.message ?? `HTTP ${res.status}`}`);
  return json.result as T;
}

const Project = z.object({
  id: z.number(),
  title: z.string(),
  status: z.string(),
  frontend_project_status: z.string().nullish(),
  description: z.string().nullish(),
  type: z.enum(["fixed", "hourly"]),
  currency: z.object({ code: z.string(), exchange_rate: z.number().nullish() }),
  budget: z.object({ minimum: z.number().nullish(), maximum: z.number().nullish() }).nullish(),
  bid_stats: z.object({ bid_count: z.number().nullish(), bid_avg: z.number().nullish() }).nullish(),
  bidperiod: z.number().nullish(),
  jobs: z.array(z.object({ name: z.string() })).nullish(),
  owner_id: z.number().nullish(),
  owner: z.unknown().optional(),
  users: z.record(z.string(), z.unknown()).nullish(),
});
type Project = z.infer<typeof Project>;

const Client = z.object({
  status: z.object({ payment_verified: z.boolean().nullish() }).nullish(),
  employer_reputation: z
    .object({ entire_history: z.object({ reviews: z.number().nullish(), overall: z.number().nullish() }).nullish() })
    .nullish(),
  location: z.object({ country: z.object({ name: z.string().nullish() }).nullish() }).nullish(),
});

/** The project as it is now, and its client when the API shows them (it does with a token). */
async function loadProject(id: string): Promise<{ project: Project; client: Bid["client"] }> {
  const raw = await api<unknown>(
    `/projects/0.1/projects/${id}/?full_description=true&job_details=true&user_details=true&user_status=true&user_employer_reputation=true&user_country_details=true`,
  );
  const project = Project.parse(raw);
  const owner = project.owner ?? (project.owner_id != null ? project.users?.[String(project.owner_id)] : undefined);
  const c = Client.safeParse(owner);
  if (!owner || !c.success) return { project, client: undefined };
  const history = c.data.employer_reputation?.entire_history;
  return {
    project,
    client: {
      paymentVerified: c.data.status?.payment_verified ?? undefined,
      reviews: history?.reviews ?? undefined,
      rating: history?.overall ?? undefined,
      country: c.data.location?.country?.name ?? undefined,
    },
  };
}

let selfId: number | null = null;
async function myUserId(): Promise<number> {
  selfId ??= (await api<{ id: number }>("/users/0.1/self/", { auth: true })).id;
  return selfId;
}

async function alreadyBid(projectId: number): Promise<boolean> {
  const r = await api<{ bids: unknown[] }>(`/projects/0.1/bids/?projects[]=${projectId}&bidders[]=${await myUserId()}`, { auth: true });
  return r.bids.length > 0;
}

async function placeBid(b: { projectId: number; amount: number; days: number; proposal: string }): Promise<number> {
  const r = await api<{ id: number }>("/projects/0.1/bids/", {
    method: "POST",
    auth: true,
    body: {
      project_id: b.projectId,
      bidder_id: await myUserId(),
      amount: b.amount,
      period: b.days,
      // Half up front as a milestone: the usual ask, and it shows the client is serious.
      milestone_percentage: 50,
      description: b.proposal,
    },
  });
  return r.id;
}

const Decision = z.object({
  bid: z.boolean(),
  reason: z.string().describe("Why, in one or two sentences"),
  hours: z.number().describe("Realistic hours for the whole job, including talking to the client and revisions"),
  amount: z.number().describe("In the project's currency: total price for fixed projects, rate per hour for hourly ones"),
  days: z.number().describe("Days to deliver"),
  proposal: z.string().describe(`The bid's text, ${PROPOSAL_MIN}-${PROPOSAL_MAX} characters; empty when not bidding`),
});

const DECIDE_SYSTEM = `You decide whether a freelance software engineer should bid on a Freelancer.com project, and if so you write the bid. You use ONLY the candidate facts given.
Decide:
- bid = true only if the facts show the candidate can deliver the work well. Skip work outside software engineering (design, marketing, writing, data entry), anything dishonest (doing exams or homework, fake reviews or accounts, scraping that breaks a site's rules, copying a product), and briefs too vague to price.
- Look at the client when shown: no verified payment and no reviews is a reason for caution, not by itself a reason to skip.
- hours: how long it really takes a careful professional, including understanding the brief, talking to the client, testing and one round of revisions. Don't shrink it to fit the budget.
- amount: within the client's budget range. Competitive with the average bid when that still pays the candidate's minimum; never below the minimum hourly pay given (for fixed projects: amount / hours ≥ the minimum). If the budget can't pay the minimum for the hours the work needs, bid = false and say so.
- days: realistic delivery time.
Proposal (when bidding):
- First person, in the language the project is written in, ${PROPOSAL_MIN}–${PROPOSAL_MAX} characters, plain text.
- Open with the client's actual problem, say briefly how you'd do it (the approach, key technologies, what they get), then the most relevant real experience from the facts. End with one concrete question about the project.
- Lead with what the candidate has done that fits; don't volunteer what they lack or haven't done (leaving it out is honest, apologising for it only loses the bid).
- Never invent experience, clients, numbers or results. No email, phone or other contact details (Freelancer.com forbids them), no placeholders, no greetings like "Dear Sir".
When not bidding, proposal = "".
In reason, call the person "the candidate".`;

/** Your minimum pay per hour in USD, from the search the project came from (Searches → Minimum pay). */
export function floorUsd(query: unknown): number | null {
  const f = (query as { filters?: { minPayUsd?: number; minPayPer?: keyof typeof HOURS_PER } } | null)?.filters;
  if (!f?.minPayUsd) return null;
  return f.minPayUsd / HOURS_PER[f.minPayPer ?? "month"];
}

/** What a bid earns per hour of the estimated work, in USD. */
export function earnsPerHourUsd(b: { kind: "fixed" | "hourly"; amount: number; hours: number }, usdPerUnit: number): number {
  return Math.round((b.kind === "fixed" ? (b.amount * usdPerUnit) / Math.max(b.hours, 1) : b.amount * usdPerUnit) * 100) / 100;
}

/**
 * The AI's decision with the fixed limits applied: amount inside the budget, at least one
 * day and one hour, a proposal of the allowed length, and the floor on pay per hour.
 */
export function settleDecision(
  d: z.infer<typeof Decision>,
  p: { kind: "fixed" | "hourly"; currency: string; usdPerUnit: number; budgetMin: number | null; budgetMax: number | null; floorUsd: number | null },
): Omit<Bid, "client" | "bidId"> {
  const amount = Math.round(Math.min(p.budgetMax ?? Infinity, Math.max(p.budgetMin ?? 0, d.amount)));
  const hours = Math.max(1, Math.round(d.hours));
  const base = { hours, amount, currency: p.currency, kind: p.kind, days: Math.max(1, Math.round(d.days)), floorUsd: p.floorUsd, proposal: d.proposal.trim() };
  const hourlyUsd = earnsPerHourUsd({ kind: p.kind, amount, hours }, p.usdPerUnit);
  if (!d.bid) return { ...base, decision: "skip", reason: d.reason, hourlyUsd };
  // No budget to clamp to and no floor: a zero or negative price is the AI's mistake, not a bid.
  if (amount < 1) return { ...base, decision: "skip", hourlyUsd, reason: `The AI priced it at ${amount} ${p.currency}. (${d.reason})` };
  if (p.floorUsd !== null && hourlyUsd < p.floorUsd) {
    return {
      ...base,
      decision: "skip",
      hourlyUsd,
      reason: `Pays about $${hourlyUsd}/h for the ~${hours} h it needs; your minimum is $${Math.round(p.floorUsd * 100) / 100}/h. (${d.reason})`,
    };
  }
  if (base.proposal.length < PROPOSAL_MIN) return { ...base, decision: "skip", hourlyUsd, reason: "The proposal came out too short to send." };
  return { ...base, proposal: base.proposal.slice(0, PROPOSAL_MAX), decision: "bid", reason: d.reason, hourlyUsd };
}

type Settle = Parameters<typeof settleDecision>[1];
/** How many times a proposal is written: the first, and once more with what it got wrong. */
const PROPOSAL_TRIES = 2;

/**
 * The AI's decision, settled (see settleDecision), with its proposal truth-checked like a
 * CV summary (unbackedClaims): no skill, technology or figure your profile can't back.
 * `terms` are what the project asks for (its skill tags, the extracted requirements), so
 * claiming one of them needs the profile to show it; `context` is the project's own text,
 * whose figures a proposal may quote (except as years of experience). A proposal that
 * fails is written again once with the problems named; if it still fails, it's a skip.
 */
export async function decideBid(
  llm: LlmProvider,
  input: { profile: Profile; prompt: string; settle: Settle; terms: string[]; context: string },
): Promise<Omit<Bid, "client" | "bidId">> {
  let prompt = input.prompt;
  for (let tries = 1; ; tries++) {
    const res = await llm.generateObject({ task: "answer", step: "freelancer-bid", system: DECIDE_SYSTEM, prompt, schema: Decision, schemaName: "freelancer_bid", maxTokens: 3000 });
    const settled = settleDecision(res.object, input.settle);
    if (settled.decision === "skip") return settled;
    const problems = proposalProblems(input.profile, settled.proposal, {
      terms: input.terms,
      numbers: [input.context, ...[res.object.amount, res.object.hours, res.object.days, settled.amount, settled.hours, settled.days].map(String)],
    });
    if (!problems.length) return settled;
    if (tries >= PROPOSAL_TRIES) {
      return { ...settled, decision: "skip", reason: `The proposal claimed what your profile doesn't back (${problems.join(", ")}), even rewritten; not sent.` };
    }
    prompt = [
      input.prompt,
      "",
      `Your last proposal claimed things the candidate facts don't back: ${problems.join(", ")}. Write the decision again: a proposal that only claims what the facts show (don't name those, or quote figures the facts or the brief don't contain), or bid = false if the project needs what the candidate lacks.`,
    ].join("\n");
  }
}

/** What a proposal claims that the profile can't back, as short labels ("Laravel", "8 years"). */
export function proposalProblems(profile: Profile, proposal: string, ctx: { terms: string[]; numbers: string[] }): string[] {
  const numbers = ctx.numbers.flatMap((t) => extractNumbers(t));
  return unbackedClaims(profile, proposal, { at: "proposal", terms: ctx.terms, numbers }).map((i) => i.detail);
}

export type BidOutcome = "placed" | "dry_run" | "skipped" | "closed";

/**
 * Judge one queued Freelancer.com project and bid on it (or record why not). Throws
 * FreelancerAuthError when the token is refused; the application goes back in the queue.
 */
export async function bidOnJob(db: Db, llm: LlmProvider, jobId: string, opts: { dryRun: boolean; log?: (m: string) => void }): Promise<{ outcome: BidOutcome; bid?: Bid }> {
  const log = opts.log ?? (() => {});
  const [row] = await db.select({ job, query: search.query }).from(job).leftJoin(search, eq(job.searchId, search.id)).where(eq(job.id, jobId));
  if (!row) throw new Error("That project no longer exists.");
  const j = row.job;
  if (j.source !== "freelancer") throw new Error("Only Freelancer.com projects are bid on.");
  const [pr] = await db.select().from(profile).where(eq(profile.id, 1));
  const parsed = Profile.safeParse(pr?.data);
  if (!parsed.success) throw new Error("Save your profile first.");

  const [app] = await db
    .update(application)
    .set({ status: "in_progress", attempts: sql`${application.attempts} + 1`, error: null, lastAttemptAt: new Date(), dryRun: opts.dryRun, retryNow: false })
    .where(eq(application.jobId, jobId))
    .returning({ id: application.id });
  if (!app) throw new Error("That project isn't queued.");
  const done = async (set: Partial<typeof application.$inferInsert> & { status: string }) => {
    await db.update(application).set({ lastAttemptAt: new Date(), ...set }).where(eq(application.id, app.id));
    await recordAttempt(db, { applicationId: app.id, source: j.source, lane: null, outcome: set.status, help: null });
  };

  try {
    const { project: p, client } = await loadProject(j.externalId);
    if (p.status !== "active" || (p.frontend_project_status && p.frontend_project_status !== "open")) {
      await done({ status: "cancelled", error: "The project is no longer open for bids." });
      await db.update(job).set({ status: "closed" }).where(eq(job.id, jobId));
      return { outcome: "closed" };
    }
    if (!opts.dryRun && (await alreadyBid(p.id))) {
      await done({ status: "submitted", error: null, submittedAt: new Date() });
      await db.update(job).set({ status: "applied" }).where(eq(job.id, jobId));
      log("you had already bid on it");
      return { outcome: "placed" };
    }

    // Without a rate, a price in another currency can't be held to your minimum in USD.
    const usdPerUnit = p.currency.exchange_rate ?? (p.currency.code === "USD" ? 1 : null);
    if (!usdPerUnit) throw new Error(`Freelancer.com gave no exchange rate for ${p.currency.code}.`);
    const floor = floorUsd(row.query);
    const inCurrency = (usd: number) => Math.ceil(usd / usdPerUnit);
    const brief = (p.description ?? j.description ?? "").slice(0, 8000);
    const skills = p.jobs?.map((x) => x.name) ?? [];
    const project = [
      `Project: ${p.title}`,
      `Type: ${p.type === "fixed" ? "fixed price" : "hourly"}`,
      `Budget: ${p.budget?.minimum ?? "?"}–${p.budget?.maximum ?? "?"} ${p.currency.code}${p.type === "hourly" ? " per hour" : ""}`,
      p.bid_stats?.bid_count != null ? `Bids so far: ${p.bid_stats.bid_count}, average ${Math.round(p.bid_stats.bid_avg ?? 0)} ${p.currency.code}` : "",
      skills.length ? `Skills asked: ${skills.join(", ")}` : "",
      client
        ? `Client: payment ${client.paymentVerified ? "verified" : "not verified"}, ${client.reviews ?? 0} reviews${client.rating ? `, rated ${client.rating.toFixed(1)}/5` : ""}${client.country ? `, ${client.country}` : ""}`
        : "Client: not shown",
      floor !== null
        ? `Candidate's minimum pay: $${floor.toFixed(2)} per hour (${inCurrency(floor)} ${p.currency.code} per hour)`
        : "Candidate's minimum pay: not set; price fairly for the work",
      "Brief:",
      brief,
    ]
      .filter((l) => l !== "")
      .join("\n");
    const req = j.requirements;
    const settled = await decideBid(llm, {
      profile: parsed.data,
      prompt: `${project}\n\nCandidate facts:\n${facts(parsed.data)}`,
      settle: {
        kind: p.type,
        currency: p.currency.code,
        usdPerUnit,
        budgetMin: p.budget?.minimum ?? null,
        budgetMax: p.budget?.maximum ?? null,
        floorUsd: floor,
      },
      terms: [...skills, ...(req ? [...req.mustHave, ...req.niceToHave] : [])],
      // The figures a proposal may quote: the client's own, not the bid count or the client's reviews.
      context: [p.title, p.budget?.minimum, p.budget?.maximum, brief].join("\n"),
    });
    const bid: Bid = { ...settled, client };
    if (bid.decision === "skip") {
      await done({ status: "cancelled", error: `Not bid: ${bid.reason}`, bid });
      return { outcome: "skipped", bid };
    }
    if (opts.dryRun) {
      await done({ status: "dry_run", bid });
      return { outcome: "dry_run", bid };
    }
    bid.bidId = await placeBid({ projectId: p.id, amount: bid.amount, days: bid.days, proposal: bid.proposal });
    await done({ status: "submitted", submittedAt: new Date(), bid });
    await db.update(job).set({ status: "applied" }).where(eq(job.id, jobId));
    return { outcome: "placed", bid };
  } catch (e) {
    if (e instanceof FreelancerAuthError) {
      // Not the project's fault: it waits for a working token.
      await db
        .update(application)
        .set({ status: "queued", error: e.message, attempts: sql`greatest(${application.attempts} - 1, 0)` })
        .where(eq(application.id, app.id));
    } else {
      await done({ status: "failed", error: (e instanceof Error ? e.message : String(e)).slice(0, 2000) });
    }
    throw e;
  }
}

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

/** Bids placed or dry-run today; skips cost nothing on Freelancer.com, so they don't count. */
export async function bidsToday(db: Db): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(application)
    .innerJoin(job, eq(application.jobId, job.id))
    .where(and(eq(job.source, "freelancer"), gte(application.lastAttemptAt, startOfToday()), inArray(application.status, ["submitted", "dry_run"])));
  return r?.n ?? 0;
}

/** Fresh Freelancer.com projects from auto-apply searches that score at least the search's minimum. */
export async function queueBids(db: Db): Promise<number> {
  const rows = await db
    .select({ id: job.id })
    .from(job)
    .innerJoin(search, eq(job.searchId, search.id))
    .where(
      and(
        eq(search.autoApply, true),
        huntActive(),
        eq(job.source, "freelancer"),
        inArray(job.status, ["new", "shortlisted"]),
        sql`${job.matchScore} >= ${search.minScore}`,
        sql`coalesce(${job.postedAt}, ${job.discoveredAt}) > now() - make_interval(days => ${FRESH_DAYS})`,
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

/**
 * Bids that can go again by themselves: failures (after 30 min × attempts, 3 at most),
 * runs the worker dropped mid-way, and dry runs once dry run is off (re-judged, since
 * the project may have moved on), all while the project is fresh.
 */
export async function requeueBids(db: Db, opts: { dryRun: boolean }): Promise<number> {
  const rows = await db
    .update(application)
    .set({ status: "queued", error: null })
    .where(
      sql`${application.id} in (
        select a.id from ${application} a join ${job} j on j.id = a.job_id
        where j.source = 'freelancer'
          and coalesce(j.posted_at, j.created_at) > now() - make_interval(days => ${FRESH_DAYS})
          and ((a.status = 'failed' and a.attempts < 3 and a.last_attempt_at < now() - make_interval(mins => 30 * a.attempts))
            or (a.status = 'in_progress' and a.last_attempt_at < now() - interval '15 minutes')
            or (a.status = 'dry_run' and ${!opts.dryRun}))
      )`,
    )
    .returning({ id: application.id });
  return rows.length;
}

/** The queued project to judge next: ones you asked to run again first, then the best match. */
export async function nextBid(db: Db) {
  const [row] = await db
    .select({ id: application.id, jobId: application.jobId, title: job.title, retryNow: application.retryNow })
    .from(application)
    .innerJoin(job, eq(application.jobId, job.id))
    .where(and(eq(application.status, "queued"), eq(job.source, "freelancer")))
    .orderBy(desc(application.retryNow), sql`${job.matchScore} desc nulls last`, application.createdAt)
    .limit(1);
  return row ?? null;
}

/**
 * How old the token is, in days. The API doesn't say when a token expires, so the first
 * time the worker sees a token is taken as the day it was made (a new token restarts it).
 */
export async function tokenAgeDays(db: Db): Promise<number | null> {
  const token = freelancerToken();
  if (!token) return null;
  const fingerprint = createHash("sha256").update(token).digest("hex").slice(0, 16);
  const [row] = await db.select().from(setting).where(eq(setting.key, "freelancer_token"));
  const seen = row?.value as { fingerprint?: string; since?: string } | undefined;
  if (seen?.fingerprint === fingerprint && seen.since) return (Date.now() - Date.parse(seen.since)) / 86_400_000;
  const value = { fingerprint, since: new Date().toISOString() };
  await db.insert(setting).values({ key: "freelancer_token", value }).onConflictDoUpdate({ target: setting.key, set: { value } });
  selfId = null;
  return 0;
}
