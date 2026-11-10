import "server-only";
import { createHash } from "node:crypto";
import { extractRequirements, importProfile, requirementCoverage, tailorCv, type JobPosting, type JobRequirements } from "@jf/core";
import { analyzePending, runSearch } from "@jf/discovery";
import { cvVersion, job } from "@jf/db";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { extractText } from "unpdf";
import type { RunEvent } from "@/lib/run-events";
import { db } from "./db";
import { getLlm, overrideFrom } from "./llm";
import { loadValidProfile } from "./queries";

type Emit = (e: RunEvent) => void;

/** Pasted CV or uploaded PDF → draft profile for review. Nothing is saved. */
export async function runImport(formData: FormData, emit: Emit) {
  let text = String(formData.get("text") ?? "").trim();
  const file = formData.get("file");
  if (file instanceof File && file.size > 0) {
    emit({ type: "step", label: "Reading the PDF" });
    const { text: pages } = await extractText(new Uint8Array(await file.arrayBuffer()), { mergePages: true });
    text = [text, pages].filter(Boolean).join("\n\n");
  }
  if (text.length < 50) return emit({ type: "error", message: "Paste your CV text or upload a PDF first." });

  emit({ type: "step", label: "Transcribing your CV" });
  const llm = await getLlm({ override: overrideFrom(formData), emit });
  emit({ type: "done", draft: await importProfile(llm, text) });
}

/** A stored job (`jobId`) or a pasted posting → tailored, truth-checked CV version. */
export async function runTailor(formData: FormData, emit: Emit) {
  const stored = await loadValidProfile();
  if (!stored) return emit({ type: "error", message: "Save your profile first." });
  const lang = formData.get("lang") === "es" ? "es" : "en";

  const target = await resolveJob(formData);
  if ("error" in target) return emit({ type: "error", message: target.error });
  const { posting, jobId } = target;
  const llm = await getLlm({ override: overrideFrom(formData), emit });

  let requirements = target.requirements;
  if (requirements) {
    emit({ type: "step", label: "Using the requirements already read from this offer" });
  } else {
    emit({ type: "step", label: "Reading the job offer" });
    requirements = await extractRequirements(llm, posting);
  }
  emit({ type: "step", label: "Tailoring your CV" });
  const result = await tailorCv(llm, stored.profile, posting, requirements);
  const { score } = requirementCoverage(stored.profile, requirements);

  emit({ type: "step", label: "Saving" });
  const [jobRow] = jobId
    ? await db.update(job).set({ requirements, matchScore: score, analyzedAt: new Date() }).where(eq(job.id, jobId)).returning({ id: job.id })
    : await db
        .insert(job)
        .values({ ...posting, requirements, matchScore: score, analyzedAt: new Date() })
        .onConflictDoUpdate({
          target: [job.source, job.externalId],
          set: { description: posting.description, requirements, matchScore: score },
        })
        .returning({ id: job.id });
  const [cv] = await db
    .insert(cvVersion)
    .values({
      kind: "tailored",
      jobId: jobRow!.id,
      profileVersion: stored.version,
      lang,
      document: result.document,
      plan: result.plan,
      issues: result.issues,
      provider: result.provider,
      model: result.model,
    })
    .returning({ id: cvVersion.id });
  revalidatePath("/");
  emit({ type: "done", redirect: `/cv/${cv!.id}` });
}

type ResolvedJob =
  | { posting: JobPosting; jobId?: string; requirements?: JobRequirements | null }
  | { error: string };

async function resolveJob(formData: FormData): Promise<ResolvedJob> {
  const jobId = String(formData.get("jobId") ?? "");
  if (jobId) {
    const [row] = await db.select().from(job).where(eq(job.id, jobId));
    if (!row) return { error: "That job no longer exists." };
    if (!row.description) return { error: "This job's description hasn't been fetched yet; run its search again later." };
    return {
      jobId,
      requirements: row.requirements,
      posting: {
        source: row.source,
        externalId: row.externalId,
        url: row.url,
        company: row.company,
        title: row.title,
        location: row.location ?? undefined,
        description: row.description,
      },
    };
  }
  const url = String(formData.get("url") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const posting: JobPosting = {
    source: "manual",
    url: url || "https://example.invalid/manual",
    company: String(formData.get("company") ?? "").trim(),
    title: String(formData.get("title") ?? "").trim(),
    description,
    // Same URL (or same text, when there's no URL) → same job row.
    externalId: createHash("sha256").update(url || description).digest("hex").slice(0, 24),
  };
  if (!posting.company || !posting.title || description.length < 100) {
    return { error: "Company, title and the full job description are required." };
  }
  return { posting };
}

/** Run a saved search now, then read the requirements of what it found (up to 10 jobs). */
export async function runSearchNow(formData: FormData, emit: Emit) {
  const searchId = String(formData.get("searchId") ?? "");
  emit({ type: "step", label: "Looking for jobs" });
  const stats = await runSearch(db, searchId, { log: (label) => emit({ type: "info", label }) });
  revalidatePath("/searches");
  revalidatePath("/jobs");
  if (stats.added || stats.described) {
    emit({ type: "step", label: "Reading the new offers" });
    const llm = await getLlm({ override: overrideFrom(formData), emit });
    const r = await analyzePending(db, llm, { limit: 10, log: (label) => emit({ type: "info", label }) });
    if (r.rateLimited) emit({ type: "info", label: "Every AI provider is at its limit; the worker will finish the rest later." });
  }
  if (stats.waiting) {
    emit({
      type: "info",
      label: `${stats.waiting} jobs are waiting for their LinkedIn description. The worker fetches one every 1–2 minutes and reads each as it arrives.`,
    });
  }
  emit({ type: "done", redirect: "/jobs" });
}
