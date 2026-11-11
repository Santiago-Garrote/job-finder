import { createHash } from "node:crypto";
import { requirementCoverage, tailorCv, type JobPosting, type Profile } from "@jf/core";
import type { LlmProvider } from "@jf/core/llm";
import { cvVersion, job, type Db } from "@jf/db";
import { and, desc, eq, gte, isNull, or, sql } from "drizzle-orm";

/**
 * Fingerprint of everything in the profile that can end up on a CV. Form answers and
 * uploaded documents are left out: changing them doesn't make a tailored CV outdated.
 */
export function cvFingerprint(p: Profile): string {
  const { basics, experiences, projects, education, skills, languages, certifications } = p;
  return createHash("sha256")
    .update(JSON.stringify({ basics, experiences, projects, education, skills, languages, certifications }))
    .digest("hex")
    .slice(0, 32);
}

/** Rough language guess for the CV headings: Spanish postings get Spanish headings. */
export function guessLang(text: string): "en" | "es" {
  const es = text.match(/\b(de|la|el|que|para|con|los|las|experiencia|conocimientos|requisitos|empresa)\b/gi)?.length ?? 0;
  const en = text.match(/\b(the|and|with|for|you|your|experience|requirements|team|our)\b/gi)?.length ?? 0;
  return es > en ? "es" : "en";
}

type Job = typeof job.$inferSelect;
type StoredProfile = { profile: Profile; version: number };

/**
 * The newest tailored CV for this job that's still current: made from the same CV-relevant
 * profile (fingerprint; profile version for CVs made before fingerprints), after the job's
 * requirements were last read, in the same language. Null when a new one would differ.
 */
export async function currentTailoredCv(db: Db, j: Job, p: StoredProfile, lang: string) {
  const [row] = await db
    .select()
    .from(cvVersion)
    .where(
      and(
        eq(cvVersion.jobId, j.id),
        eq(cvVersion.kind, "tailored"),
        eq(cvVersion.lang, lang),
        or(eq(cvVersion.profileHash, cvFingerprint(p.profile)), and(isNull(cvVersion.profileHash), eq(cvVersion.profileVersion, p.version))),
        j.analyzedAt ? gte(cvVersion.createdAt, j.analyzedAt) : sql`true`,
      ),
    )
    .orderBy(desc(cvVersion.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * The CV to apply with: the current tailored one if there is one (no AI call), otherwise
 * a newly tailored one. A new CV is only made when it could come out different: the
 * CV-relevant profile changed, the requirements were read again, or the language differs.
 */
export async function cvForJob(db: Db, llm: LlmProvider, j: Job, p: StoredProfile, log: (m: string) => void) {
  const lang = guessLang(j.description!);
  const current = await currentTailoredCv(db, j, p, lang);
  if (current) {
    log(`Using the CV tailored ${current.createdAt.toLocaleString()} (nothing it depends on has changed)`);
    return current;
  }
  log("Tailoring your CV for this job");
  const posting: JobPosting = {
    source: j.source,
    externalId: j.externalId,
    url: j.url,
    company: j.company,
    title: j.title,
    location: j.location ?? undefined,
    description: j.description!,
  };
  const result = await tailorCv(llm, p.profile, posting, j.requirements ?? undefined);
  if (!j.requirements) {
    await db
      .update(job)
      .set({ requirements: result.requirements, matchScore: requirementCoverage(p.profile, result.requirements).score, analyzedAt: new Date() })
      .where(eq(job.id, j.id));
  }
  const [cv] = await db
    .insert(cvVersion)
    .values({
      kind: "tailored",
      jobId: j.id,
      profileVersion: p.version,
      profileHash: cvFingerprint(p.profile),
      lang,
      document: result.document,
      plan: result.plan,
      issues: result.issues,
      provider: result.provider,
      model: result.model,
    })
    .returning();
  return cv!;
}
