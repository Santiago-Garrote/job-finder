import { JobRequirements, type JobPosting } from "../job.ts";
import type { LlmProvider } from "../llm/types.ts";
import type { Profile } from "../profile.ts";
import { tailoredCvDocument, type CvDocument } from "./document.ts";
import { TailorPlan } from "./plan.ts";
import { EXTRACT_SYSTEM, TAILOR_SYSTEM, extractPrompt, tailorPrompt } from "./prompt.ts";
import { validateTailorPlan, type ValidationIssue } from "./validate.ts";

export * from "./document.ts";
export * from "./plan.ts";
export * from "./validate.ts";

export function extractRequirements(llm: LlmProvider, job: JobPosting): Promise<JobRequirements> {
  return llm.generateObject({
    system: EXTRACT_SYSTEM,
    prompt: extractPrompt(job),
    schema: JobRequirements,
    schemaName: "job_requirements",
    maxTokens: 4000,
  });
}

export interface TailorResult {
  requirements: JobRequirements;
  /** The plan after validation: what the document was built from. */
  plan: TailorPlan;
  /** What the validator removed. Stored with the CV version for auditing. */
  issues: ValidationIssue[];
  document: CvDocument;
  provider: string;
  model: string;
}

export async function tailorCv(
  llm: LlmProvider,
  profile: Profile,
  job: JobPosting,
  requirements?: JobRequirements,
): Promise<TailorResult> {
  const req = requirements ?? (await extractRequirements(llm, job));
  const raw = await llm.generateObject({
    system: TAILOR_SYSTEM,
    prompt: tailorPrompt(profile, job, req),
    schema: TailorPlan,
    schemaName: "tailor_plan",
  });
  const { plan, issues } = validateTailorPlan(profile, raw, req);
  return {
    requirements: req,
    plan,
    issues,
    document: tailoredCvDocument(profile, plan),
    provider: llm.name,
    model: llm.model,
  };
}
