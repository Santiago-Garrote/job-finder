import "server-only";
import { createHash } from "node:crypto";
import { extractRequirements, importProfile, requirementCoverage, tailorCv, type JobPosting } from "@jf/core";
import { cvVersion, job } from "@jf/db";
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

/** Job posting → requirements → tailored, truth-checked CV version. */
export async function runTailor(formData: FormData, emit: Emit) {
  const stored = await loadValidProfile();
  if (!stored) return emit({ type: "error", message: "Save your profile first." });

  const url = String(formData.get("url") ?? "").trim();
  const posting: JobPosting = {
    source: "manual",
    url: url || "https://example.invalid/manual",
    company: String(formData.get("company") ?? "").trim(),
    title: String(formData.get("title") ?? "").trim(),
    description: String(formData.get("description") ?? "").trim(),
    // Same URL (or same text, when there's no URL) → same job row.
    externalId: createHash("sha256").update(url || String(formData.get("description") ?? "")).digest("hex").slice(0, 24),
  };
  if (!posting.company || !posting.title || posting.description.length < 100) {
    return emit({ type: "error", message: "Company, title and the full job description are required." });
  }
  const lang = formData.get("lang") === "es" ? "es" : "en";
  const llm = await getLlm({ override: overrideFrom(formData), emit });

  emit({ type: "step", label: "Reading the job offer" });
  const requirements = await extractRequirements(llm, posting);
  emit({ type: "step", label: "Tailoring your CV" });
  const result = await tailorCv(llm, stored.profile, posting, requirements);
  const { score } = requirementCoverage(stored.profile, requirements);

  emit({ type: "step", label: "Saving" });
  const [jobRow] = await db
    .insert(job)
    .values({ ...posting, requirements, matchScore: score })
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
