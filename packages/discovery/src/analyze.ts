import { extractRequirements, Profile, requirementCoverage } from "@jf/core";
import { LlmError, type LlmProvider } from "@jf/core/llm";
import { job, profile, type Db } from "@jf/db";
import { and, asc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";

export const MAX_ANALYZE_ATTEMPTS = 3;

export interface AnalyzeResult {
  analyzed: number;
  failed: number;
  /** Every provider is rate limited; try again later. */
  rateLimited: boolean;
}

async function currentProfile(db: Db) {
  const [row] = await db.select().from(profile).where(eq(profile.id, 1));
  const parsed = Profile.safeParse(row?.data);
  return parsed.success ? parsed.data : null;
}

/**
 * Extract requirements for jobs that don't have them yet (oldest first) and score
 * them against the profile. Stops early when every provider is rate limited.
 */
export async function analyzePending(
  db: Db,
  llm: LlmProvider,
  opts: { limit?: number; log?: (m: string) => void; /** Only this job. */ jobId?: string } = {},
): Promise<AnalyzeResult> {
  const log = opts.log ?? (() => {});
  const pending = await db
    .select()
    .from(job)
    .where(
      and(
        isNull(job.requirements),
        lt(job.analyzeAttempts, MAX_ANALYZE_ATTEMPTS),
        sql`${job.description} <> ''`,
        opts.jobId ? eq(job.id, opts.jobId) : undefined,
      ),
    )
    .orderBy(asc(job.discoveredAt))
    .limit(opts.limit ?? 20);
  const result: AnalyzeResult = { analyzed: 0, failed: 0, rateLimited: false };
  if (!pending.length) return result;
  const p = await currentProfile(db);

  for (const j of pending) {
    try {
      const requirements = await extractRequirements(llm, {
        source: j.source,
        externalId: j.externalId,
        url: j.url,
        company: j.company,
        title: j.title,
        location: j.location ?? undefined,
        description: j.description!,
      });
      await db
        .update(job)
        .set({
          requirements,
          // The source didn't say what kind of work it is; take what the AI read.
          ...(!j.engagement.length && requirements.engagement?.length ? { engagement: requirements.engagement } : {}),
          matchScore: p ? requirementCoverage(p, requirements).score : null,
          analyzedAt: new Date(),
          analyzeError: null,
        })
        .where(eq(job.id, j.id));
      result.analyzed++;
      log(`Analyzed ${j.title} · ${j.company}`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof LlmError && e.reason === "rate_limited") {
        result.rateLimited = true;
        log("All AI providers are rate limited; pausing analysis");
        break;
      }
      await db
        .update(job)
        .set({ analyzeAttempts: sql`${job.analyzeAttempts} + 1`, analyzeError: message.slice(0, 1000) })
        .where(eq(job.id, j.id));
      result.failed++;
      log(`Couldn't analyze ${j.title}: ${message.split("\n")[0]}`);
    }
  }
  return result;
}

/** Recompute match scores from stored requirements (no LLM). Run after the profile changes. */
export async function rescoreAll(db: Db, p: Profile): Promise<number> {
  const rows = await db.select({ id: job.id, requirements: job.requirements }).from(job).where(isNotNull(job.requirements));
  for (const r of rows) {
    await db
      .update(job)
      .set({ matchScore: requirementCoverage(p, r.requirements!).score })
      .where(eq(job.id, r.id));
  }
  return rows.length;
}
