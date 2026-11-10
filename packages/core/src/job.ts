import { z } from "zod";

export const JobSource = z.enum(["linkedin", "greenhouse", "lever", "ashby", "workable", "manual"]);
export type JobSource = z.infer<typeof JobSource>;

/** A job posting as discovered, before any analysis. */
export const JobPosting = z.object({
  source: JobSource,
  externalId: z.string(),
  url: z.url(),
  company: z.string(),
  title: z.string(),
  location: z.string().optional(),
  remote: z.boolean().optional(),
  description: z.string(),
  postedAt: z.date().optional(),
});
export type JobPosting = z.infer<typeof JobPosting>;

/**
 * What the LLM extracts from a job description. Kept free of string-format/length
 * constraints because it doubles as a structured-output schema.
 */
export const JobRequirements = z.object({
  seniority: z.enum(["intern", "junior", "mid", "senior", "lead", "unknown"]),
  mustHave: z.array(z.string()).describe("Required skills/technologies, short canonical names"),
  niceToHave: z.array(z.string()).describe("Preferred/bonus skills/technologies"),
  keywords: z.array(z.string()).describe("Other domain terms worth mirroring (e.g. 'payments', 'B2B SaaS')"),
  yearsExperience: z.number().nullable().describe("Minimum years required, null if unstated"),
  spokenLanguages: z.array(z.string()),
  summary: z.string().describe("One or two sentences on what the role actually does"),
});
export type JobRequirements = z.infer<typeof JobRequirements>;
