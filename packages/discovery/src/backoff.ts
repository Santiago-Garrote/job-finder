import { setting, type Db } from "@jf/db";
import { eq } from "drizzle-orm";
import { z } from "zod";

/**
 * Per-source pause after a 429. Throttling is per IP, so it applies to every search on
 * that source. Each consecutive refusal doubles the pause; a clean run resets it.
 */
const KEY = "source_backoff";
const FIRST_PAUSE_MS = 6 * 3_600_000;
const MAX_PAUSE_MS = 48 * 3_600_000;

const Backoff = z.record(z.string(), z.object({ until: z.iso.datetime(), strikes: z.number().int().positive() }));
type Backoff = z.infer<typeof Backoff>;

async function read(db: Db): Promise<Backoff> {
  const [row] = await db.select().from(setting).where(eq(setting.key, KEY));
  const parsed = Backoff.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : {};
}

async function write(db: Db, value: Backoff) {
  await db.insert(setting).values({ key: KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
}

/** When the source may be asked again, or null if it isn't paused. */
export async function pausedUntil(db: Db, source: string, now = new Date()): Promise<Date | null> {
  const entry = (await read(db))[source];
  const until = entry && new Date(entry.until);
  return until && until > now ? until : null;
}

/** Sources currently paused, for listing. */
export async function pausedSources(db: Db, now = new Date()): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  for (const [source, { until }] of Object.entries(await read(db))) {
    if (new Date(until) > now) out.set(source, new Date(until));
  }
  return out;
}

export async function recordThrottle(db: Db, source: string, now = new Date()): Promise<Date> {
  const all = await read(db);
  const strikes = (all[source]?.strikes ?? 0) + 1;
  const until = new Date(now.getTime() + Math.min(FIRST_PAUSE_MS * 2 ** (strikes - 1), MAX_PAUSE_MS));
  await write(db, { ...all, [source]: { until: until.toISOString(), strikes } });
  return until;
}

export async function clearThrottle(db: Db, source: string) {
  const all = await read(db);
  if (!all[source]) return;
  delete all[source];
  await write(db, all);
}
