import { huntActive, job, search, type Db } from "@jf/db";
import { and, asc, eq, isNull, lte, notInArray, or, sql, type SQL } from "drizzle-orm";
import { clearThrottle, pausedSources, pausedUntil, recordThrottle } from "./backoff.ts";
import { rejectReason } from "./filters.ts";
import { parseSearchQuery, type SearchQuery } from "./query.ts";
import { listAshby } from "./sources/ashby.ts";
import { listFreelancer } from "./sources/freelancer.ts";
import { listGreenhouse } from "./sources/greenhouse.ts";
import { listHackerNews } from "./sources/hackernews.ts";
import { listLever } from "./sources/lever.ts";
import { describeLinkedIn, listLinkedIn } from "./sources/linkedin.ts";
import { SourceError, type Listing, type SourceContext } from "./sources/types.ts";
import { listWeWorkRemotely } from "./sources/weworkremotely.ts";

export interface RunStats {
  fetched: number;
  kept: number;
  added: number;
  /** Descriptions fetched this run (LinkedIn). */
  described?: number;
  /** Jobs from this search still waiting for their description. */
  waiting?: number;
}

export interface RunOptions {
  log?: (message: string) => void;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const BOARD_LISTERS = { greenhouse: listGreenhouse, lever: listLever, ashby: listAshby } as const;

interface Listed {
  listings: Listing[];
  errors: string[];
  throttled: boolean;
}

/** Fetch listings for a search. Board errors are reported and skipped, not fatal. */
async function list(q: SearchQuery, ctx: SourceContext): Promise<Listed> {
  if (q.source === "linkedin") return { ...(await listLinkedIn(q.query, ctx)), errors: [] };
  if (q.source === "freelancer") return { listings: await listFreelancer(q.query, ctx), errors: [], throttled: false };
  if (q.source === "hackernews") return { listings: await listHackerNews(q.query, ctx), errors: [], throttled: false };
  if (q.source === "weworkremotely") return { listings: await listWeWorkRemotely(q.query, ctx), errors: [], throttled: false };
  const out: Listed = { listings: [], errors: [], throttled: false };
  for (const board of q.query.boards) {
    try {
      const found = await BOARD_LISTERS[q.source](board, ctx);
      ctx.log(`${board}: ${found.length} open positions`);
      out.listings.push(...found);
    } catch (e) {
      out.errors.push(`${board}: ${e instanceof Error ? e.message : String(e)}`);
      ctx.log(`${board}: failed (${e instanceof Error ? e.message : String(e)})`);
      if (e instanceof SourceError && e.throttled) {
        out.throttled = true;
        break;
      }
    }
  }
  return out;
}

const time = (d: Date) =>
  d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : d.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** LinkedIn limits bursts, so a run fetches only a few descriptions itself. */
const IN_RUN_DESCRIPTIONS = 3;

/**
 * Run one saved search: list, filter, store the new postings, then fetch a few missing
 * descriptions (LinkedIn). Postings are stored before their descriptions, so a refusal
 * halfway keeps everything found; the worker fetches the rest one at a time
 * (describeNext). Requirement extraction happens later (analyze.ts).
 */
export async function runSearch(db: Db, searchId: string, opts: RunOptions = {}): Promise<RunStats> {
  const ctx: SourceContext = {
    fetch: opts.fetch ?? fetch,
    log: opts.log ?? (() => {}),
    sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
  const [row] = await db.select().from(search).where(eq(search.id, searchId));
  if (!row) throw new Error("Search not found");

  const stats: RunStats = { fetched: 0, kept: 0, added: 0 };
  const errors: string[] = [];
  let throttled = false;
  try {
    const q = parseSearchQuery(row.source, row.query);
    const paused = await pausedUntil(db, row.source);
    if (paused) ctx.log(`${row.source} refused recently and is paused until ${time(paused)}; trying anyway`);
    ctx.log(`Searching ${row.source}`);
    const listed = await list(q, ctx);
    errors.push(...listed.errors);
    throttled = listed.throttled;
    stats.fetched = listed.listings.length;

    const kept: Listing[] = [];
    const dropped = new Map<string, number>();
    for (const l of listed.listings) {
      const reason = rejectReason(l, q.query.filters);
      if (reason) dropped.set(reason, (dropped.get(reason) ?? 0) + 1);
      else kept.push(l);
    }
    stats.kept = kept.length;
    const why = [...dropped].map(([reason, n]) => `${n} ${reason}`).join(", ");
    ctx.log(`${kept.length} of ${stats.fetched} match your filters${why ? ` (dropped: ${why})` : ""}`);

    if (kept.length) {
      const inserted = await db
        .insert(job)
        .values(kept.map((l) => ({ ...l, engagement: l.engagement ?? [], description: l.description ?? null, searchId: row.id })))
        .onConflictDoNothing()
        .returning({ id: job.id });
      stats.added = inserted.length;
      ctx.log(stats.added ? `${stats.added} new, ${kept.length - stats.added} already seen` : "Nothing new");
    }

    if (q.source === "linkedin" && !throttled) {
      const d = await describeMissing(db, ctx, { where: awaitingDescription(row.id), limit: IN_RUN_DESCRIPTIONS });
      stats.described = d.described;
      throttled = d.throttled;
      errors.push(...d.errors);
    }
    if (q.source === "linkedin") stats.waiting = await waitingCount(db, row.id);
  } catch (e) {
    if (e instanceof SourceError && e.throttled) throttled = true;
    else {
      errors.push(e instanceof Error ? e.message : String(e));
      throw e;
    }
  } finally {
    if (throttled) {
      const until = await recordThrottle(db, row.source);
      const message = `${row.source} is throttling requests; paused until ${time(until)}`;
      errors.unshift(message);
      ctx.log(message);
    } else if (!errors.length) {
      await clearThrottle(db, row.source);
    }
    await db
      .update(search)
      .set({ lastRunAt: new Date(), lastRunStats: stats, lastError: errors.length ? errors.join("\n").slice(0, 2000) : null })
      .where(eq(search.id, row.id));
  }
  ctx.log(`Added ${stats.added} job${stats.added === 1 ? "" : "s"}${stats.described ? `, read ${stats.described} descriptions` : ""}`);
  return stats;
}

/** Enabled searches whose interval has passed since their last run, skipping paused sources. */
export async function dueSearches(db: Db, now = new Date()) {
  const paused = await pausedSources(db, now);
  const rows = await db
    .select({ id: search.id, name: search.name, source: search.source })
    .from(search)
    .where(
      and(
        eq(search.enabled, true),
        huntActive(),
        or(isNull(search.lastRunAt), lte(search.lastRunAt, sql`${now.toISOString()}::timestamptz - make_interval(hours => ${search.intervalHours})`)),
      ),
    );
  return rows.filter((r) => !paused.has(r.source));
}

/** LinkedIn jobs still without a description, ignoring closed and skipped ones. */
export const awaitingDescription = (searchId?: string | typeof search.id) =>
  and(
    eq(job.source, "linkedin"),
    isNull(job.description),
    notInArray(job.status, ["closed", "skipped"]),
    searchId ? eq(job.searchId, searchId) : undefined,
  );

/**
 * LinkedIn jobs with a description but not yet checked for Easy Apply (fetched before
 * the check existed). Fetching the page again fills it in.
 */
export const awaitingApplyCheck = () =>
  and(eq(job.source, "linkedin"), sql`${job.description} <> ''`, isNull(job.applyMethod), notInArray(job.status, ["closed", "skipped"]));

async function waitingCount(db: Db, searchId?: string) {
  const [w] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(job).where(awaitingDescription(searchId));
  return w?.n ?? 0;
}

/** Fetch LinkedIn descriptions for stored jobs that lack one, oldest first, stopping at a refusal. */
async function describeMissing(db: Db, ctx: SourceContext, opts: { where: SQL | undefined; limit: number }) {
  const missing = await db.select().from(job).where(opts.where).orderBy(asc(job.discoveredAt)).limit(opts.limit);
  const out = { described: 0, throttled: false, errors: [] as string[] };
  for (const j of missing) {
    ctx.log(`Reading ${j.title} · ${j.company}`);
    try {
      const { description, applyMethod, engagement } = await describeLinkedIn(j.externalId, ctx);
      // An empty page means the posting was taken down.
      await db
        .update(job)
        .set(description ? { description, applyMethod, ...(engagement.length ? { engagement } : {}) } : { description: "", status: "closed" })
        .where(eq(job.id, j.id));
      if (description) out.described++;
    } catch (e) {
      if (e instanceof SourceError && e.throttled) {
        out.throttled = true;
        break;
      }
      out.errors.push(`${j.title}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/**
 * Worker step: fetch one missing LinkedIn description, unless LinkedIn is paused.
 * Spread over time this stays under LinkedIn's burst limit. Returns how many are left.
 */
export async function describeNext(db: Db, opts: RunOptions = {}): Promise<{ described: number; waiting: number }> {
  const ctx: SourceContext = {
    fetch: opts.fetch ?? fetch,
    log: opts.log ?? (() => {}),
    sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
  if (await pausedUntil(db, "linkedin")) return { described: 0, waiting: await waitingCount(db) };
  const d = await describeMissing(db, ctx, { where: or(awaitingDescription(), awaitingApplyCheck()), limit: 1 });
  if (d.throttled) ctx.log(`LinkedIn is throttling requests; paused until ${time(await recordThrottle(db, "linkedin"))}`);
  else if (d.described) await clearThrottle(db, "linkedin");
  for (const e of d.errors) ctx.log(e);
  return { described: d.described, waiting: await waitingCount(db) };
}

export type DescribeJobResult =
  | { status: "described" }
  | { status: "gone" }
  | { status: "throttled"; until: Date }
  | { status: "failed"; error: string };

/** Fetch one job's LinkedIn description on demand (job page), even while LinkedIn is paused. */
export async function describeJob(db: Db, jobId: string, opts: RunOptions = {}): Promise<DescribeJobResult> {
  const ctx: SourceContext = {
    fetch: opts.fetch ?? fetch,
    log: opts.log ?? (() => {}),
    sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
  // Asked for explicitly, so fetch it whatever its status.
  const d = await describeMissing(db, ctx, { where: and(eq(job.id, jobId), eq(job.source, "linkedin"), or(isNull(job.description), isNull(job.applyMethod))), limit: 1 });
  if (d.throttled) return { status: "throttled", until: await recordThrottle(db, "linkedin") };
  if (d.errors[0]) return { status: "failed", error: d.errors[0] };
  if (!d.described) return { status: "gone" };
  await clearThrottle(db, "linkedin");
  return { status: "described" };
}
