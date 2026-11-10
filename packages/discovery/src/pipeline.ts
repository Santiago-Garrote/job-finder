import { job, search, type Db } from "@jf/db";
import { and, asc, eq, isNull, lte, ne, or, sql } from "drizzle-orm";
import { clearThrottle, pausedSources, pausedUntil, recordThrottle } from "./backoff.ts";
import { rejectReason } from "./filters.ts";
import { parseSearchQuery, type SearchQuery } from "./query.ts";
import { listAshby } from "./sources/ashby.ts";
import { listGreenhouse } from "./sources/greenhouse.ts";
import { listLever } from "./sources/lever.ts";
import { describeLinkedIn, listLinkedIn } from "./sources/linkedin.ts";
import { SourceError, type Listing, type SourceContext } from "./sources/types.ts";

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

const time = (d: Date) => d.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Run one saved search: list, filter, store the new postings, then fetch missing
 * descriptions (LinkedIn) for this search's jobs. Postings are stored before their
 * descriptions, so a refusal halfway keeps everything found and the next run picks
 * up where this one stopped. Requirement extraction happens later (analyze.ts).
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

    const kept = listed.listings.filter((l) => !rejectReason(l, q.query.filters));
    stats.kept = kept.length;
    ctx.log(`${kept.length} of ${stats.fetched} match your filters`);

    if (kept.length) {
      const inserted = await db
        .insert(job)
        .values(kept.map((l) => ({ ...l, description: l.description ?? null, searchId: row.id })))
        .onConflictDoNothing()
        .returning({ id: job.id });
      stats.added = inserted.length;
      ctx.log(stats.added ? `${stats.added} new, ${kept.length - stats.added} already seen` : "Nothing new");
    }

    if (q.source === "linkedin") {
      const missing = await db
        .select()
        .from(job)
        .where(and(eq(job.searchId, row.id), isNull(job.description), ne(job.status, "closed")))
        .orderBy(asc(job.discoveredAt))
        .limit(q.query.maxResults);
      stats.described = 0;
      for (const [i, j] of missing.entries()) {
        if (throttled) break;
        ctx.log(`Reading ${i + 1}/${missing.length}: ${j.title} · ${j.company}`);
        try {
          const description = await describeLinkedIn(j.externalId, ctx);
          // An empty page means the posting was taken down.
          await db
            .update(job)
            .set(description ? { description } : { description: "", status: "closed" })
            .where(eq(job.id, j.id));
          if (description) stats.described++;
        } catch (e) {
          if (e instanceof SourceError && e.throttled) throttled = true;
          else errors.push(`${j.title}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      const [w] = await db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(job)
        .where(and(eq(job.searchId, row.id), isNull(job.description), ne(job.status, "closed")));
      stats.waiting = w?.n ?? 0;
    }
  } catch (e) {
    if (e instanceof SourceError && e.throttled) throttled = true;
    else {
      errors.push(e instanceof Error ? e.message : String(e));
      throw e;
    }
  } finally {
    if (throttled) {
      const until = await recordThrottle(db, row.source);
      const message = `${row.source} is throttling requests; paused until ${time(until)}${stats.waiting ? `. ${stats.waiting} jobs will get their descriptions then` : ""}`;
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
        or(isNull(search.lastRunAt), lte(search.lastRunAt, sql`${now.toISOString()}::timestamptz - make_interval(hours => ${search.intervalHours})`)),
      ),
    );
  return rows.filter((r) => !paused.has(r.source));
}
