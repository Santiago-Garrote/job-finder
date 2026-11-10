"use server";

import { createHash } from "node:crypto";
import {
  extractRequirements,
  importProfile,
  Profile,
  withReferencedSkills,
  requirementCoverage,
  tailorCv,
  type JobPosting,
  type ProfileInput,
} from "@jf/core";
import { providerFromEnv } from "@jf/core/llm";
import { cvVersion, job, profile } from "@jf/db";
import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { extractText } from "unpdf";
import { db } from "./db";
import { loadValidProfile } from "./queries";

export type FieldError = { path: string; message: string };
export type SaveResult = { ok: true; version: number; saved: Profile } | { ok: false; errors: FieldError[] };

export async function saveProfile(input: ProfileInput): Promise<SaveResult> {
  const parsed = Profile.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        // Empty optional fields are dropped before validation, so "received undefined" means a required field is blank.
        message: i.message.includes("received undefined") ? "Required" : i.message,
      })),
    };
  }
  const saved = withReferencedSkills(parsed.data);
  const [row] = await db
    .insert(profile)
    .values({ id: 1, data: saved })
    .onConflictDoUpdate({
      target: profile.id,
      set: { data: saved, version: sql`${profile.version} + 1`, updatedAt: new Date() },
    })
    .returning({ version: profile.version });
  revalidatePath("/", "layout");
  return { ok: true, version: row!.version, saved };
}

export type ImportResult = { ok: true; draft: ProfileInput } | { ok: false; error: string };

/** Turn a pasted CV or an uploaded PDF (LinkedIn "Save to PDF" works) into a draft profile. Nothing is saved. */
export async function importProfileAction(formData: FormData): Promise<ImportResult> {
  let text = String(formData.get("text") ?? "").trim();
  const file = formData.get("file");
  if (file instanceof File && file.size > 0) {
    const { text: pages } = await extractText(new Uint8Array(await file.arrayBuffer()), { mergePages: true });
    text = [text, pages].filter(Boolean).join("\n\n");
  }
  if (text.length < 50) return { ok: false, error: "Paste your CV text or upload a PDF first." };
  try {
    return { ok: true, draft: await importProfile(providerFromEnv(), text) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export type TailorState = { error?: string };

export async function tailorAction(_prev: TailorState, formData: FormData): Promise<TailorState> {
  const stored = await loadValidProfile();
  if (!stored) return { error: "Save your profile first." };

  const posting: JobPosting = {
    source: "manual",
    url: String(formData.get("url") || "https://example.invalid/manual"),
    company: String(formData.get("company") ?? "").trim(),
    title: String(formData.get("title") ?? "").trim(),
    description: String(formData.get("description") ?? "").trim(),
    externalId: "",
  };
  if (!posting.company || !posting.title || posting.description.length < 100) {
    return { error: "Company, title and the full job description are required." };
  }
  // Same URL (or same text, when there's no URL) → same job row.
  posting.externalId = createHash("sha256")
    .update(formData.get("url") ? posting.url : posting.description)
    .digest("hex")
    .slice(0, 24);
  const lang = formData.get("lang") === "es" ? "es" : "en";

  let cvId: string;
  try {
    const llm = providerFromEnv();
    const requirements = await extractRequirements(llm, posting);
    const result = await tailorCv(llm, stored.profile, posting, requirements);
    const { score } = requirementCoverage(stored.profile, requirements);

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
    cvId = cv!.id;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/");
  redirect(`/cv/${cvId}`);
}
