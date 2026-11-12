import { z } from "zod";

export const JobSource = z.enum(["linkedin", "greenhouse", "lever", "ashby", "workable", "manual", "freelancer", "hackernews", "weworkremotely"]);
export type JobSource = z.infer<typeof JobSource>;

/** How the work is engaged: employment or not. A posting can offer several ("full-time or contract"). */
export const Engagement = z.enum(["full_time", "part_time", "contract", "freelance", "temporary", "internship"]);
export type Engagement = z.infer<typeof Engagement>;

/**
 * What a posting pays, as stated. `project` is a fixed budget for the whole job.
 * The USD amounts are converted when found, so searches can compare across currencies.
 */
export const Pay = z.object({
  period: z.enum(["hour", "day", "month", "year", "project"]),
  currency: z.string(),
  min: z.number().nullable(),
  max: z.number().nullable(),
  minUsd: z.number().nullable(),
  maxUsd: z.number().nullable(),
});
export type Pay = z.infer<typeof Pay>;

/** Working hours in each pay period, for comparing an hourly rate with a monthly or yearly wage. */
export const HOURS_PER = { hour: 1, day: 8, month: 160, year: 1920 } as const;

/** A job posting as discovered, before any analysis. */
export const JobPosting = z.object({
  source: JobSource,
  externalId: z.string(),
  url: z.url(),
  company: z.string(),
  title: z.string(),
  location: z.string().optional(),
  remote: z.boolean().optional(),
  /** Empty when the source doesn't say; the AI fills it in when it reads the description. */
  engagement: z.array(Engagement).optional(),
  pay: Pay.optional(),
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
  /** Required for structured output, but missing on requirements stored before it was asked for. */
  engagement: z
    .array(Engagement)
    .describe("How the work is offered, only if the posting says: full_time, part_time, contract, freelance (a one-off project or gig), temporary, internship. Empty if unstated"),
  summary: z.string().describe("One or two sentences on what the role actually does"),
});
export type JobRequirements = z.infer<typeof JobRequirements>;
