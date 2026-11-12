import { Engagement } from "@jf/core";
import { z } from "zod";

/** Applied to every listing before anything is stored or sent to an LLM. */
export const SearchFilters = z.object({
  /** Title must contain at least one of these (case-insensitive). Empty = any title. */
  titleInclude: z.array(z.string().min(1)).default([]),
  /** Title must contain none of these. */
  titleExclude: z.array(z.string().min(1)).default([]),
  /** Location must contain one of these. "remote" also matches jobs flagged remote. Empty = anywhere. */
  locationInclude: z.array(z.string().min(1)).default([]),
  remoteOnly: z.boolean().default(false),
  /** Skip postings older than this. */
  maxAgeDays: z.number().int().positive().optional(),
  /** Keep only these kinds of work. Postings that don't say pass, and are checked again once the AI has read them. */
  engagement: z.array(Engagement).default([]),
  /**
   * Skip work paying less than this many USD per `minPayPer`. Pay stated for another period
   * is converted (a month is 160 h, a year 1920 h). Unstated pay and fixed budgets pass.
   */
  minPayUsd: z.number().positive().optional(),
  minPayPer: z.enum(["hour", "month", "year"]).default("month"),
  /** Skip fixed-budget projects whose budget tops out below this, in USD. */
  minProjectUsd: z.number().positive().optional(),
});
export type SearchFilters = z.infer<typeof SearchFilters>;

/** Greenhouse / Lever / Ashby: company job boards by slug (jobs.lever.co/<slug>). */
export const BoardsQuery = z.object({
  boards: z.array(z.string().trim().min(1)).min(1, "add at least one company"),
  filters: SearchFilters.default(SearchFilters.parse({})),
});
export type BoardsQuery = z.infer<typeof BoardsQuery>;

export const LinkedInQuery = z.object({
  keywords: z.string().trim().min(1),
  location: z.string().trim().default(""),
  remote: z.boolean().default(false),
  postedWithin: z.enum(["day", "week", "month"]).default("week"),
  maxResults: z.number().int().min(10).max(200).default(50),
  /** LinkedIn's "Job type" filter. Empty = any. */
  jobTypes: z.array(z.enum(["full_time", "part_time", "contract", "temporary", "internship"])).default([]),
  filters: SearchFilters.default(SearchFilters.parse({})),
});
export type LinkedInQuery = z.infer<typeof LinkedInQuery>;

/**
 * Freelancer.com: open projects you bid on, by skill tags and/or keywords. Skills are
 * the precise one: its keyword search matches any single word of the text.
 */
export const FreelancerQuery = z
  .object({
    /** Freelancer.com's skill names ("Java", "React.js", "Spring Boot"); a project must be tagged with one. */
    skills: z.array(z.string().trim().min(1)).default([]),
    keywords: z.string().trim().default(""),
    /** Fixed-price, hourly, or both when empty. */
    projectTypes: z.array(z.enum(["fixed", "hourly"])).default([]),
    /** Project languages ("en", "es"). Empty = any. */
    languages: z.array(z.string().trim().min(2)).default([]),
    maxResults: z.number().int().min(10).max(200).default(50),
    filters: SearchFilters.default(SearchFilters.parse({})),
  })
  .refine((q) => q.skills.length > 0 || q.keywords !== "", { message: "give at least one skill or some keywords" });
export type FreelancerQuery = z.infer<typeof FreelancerQuery>;

/** Hacker News' monthly "Who is hiring?" thread: one posting per comment. */
export const HackerNewsQuery = z.object({
  /** A post must mention one of these, as a whole term ("node" matches "Node.js", not "REVNODE"). Empty = every post. */
  keywords: z.array(z.string().trim().min(1)).default([]),
  filters: SearchFilters.default(SearchFilters.parse({})),
});
export type HackerNewsQuery = z.infer<typeof HackerNewsQuery>;

export const WWR_CATEGORIES = ["programming", "full-stack-programming", "back-end-programming", "front-end-programming", "devops-sysadmin"] as const;

/** We Work Remotely: remote-only job board, by category feed. */
export const WeWorkRemotelyQuery = z.object({
  categories: z.array(z.enum(WWR_CATEGORIES)).min(1, "pick at least one category"),
  filters: SearchFilters.default(SearchFilters.parse({})),
});
export type WeWorkRemotelyQuery = z.infer<typeof WeWorkRemotelyQuery>;

export const DISCOVERY_SOURCES = ["linkedin", "greenhouse", "lever", "ashby", "freelancer", "hackernews", "weworkremotely"] as const;
export type DiscoverySource = (typeof DISCOVERY_SOURCES)[number];

export type SearchQuery =
  | { source: "linkedin"; query: LinkedInQuery }
  | { source: "greenhouse" | "lever" | "ashby"; query: BoardsQuery }
  | { source: "freelancer"; query: FreelancerQuery }
  | { source: "hackernews"; query: HackerNewsQuery }
  | { source: "weworkremotely"; query: WeWorkRemotelyQuery };

export function parseSearchQuery(source: string, raw: unknown): SearchQuery {
  if (source === "linkedin") return { source, query: LinkedInQuery.parse(raw) };
  if (source === "greenhouse" || source === "lever" || source === "ashby") return { source, query: BoardsQuery.parse(raw) };
  if (source === "freelancer") return { source, query: FreelancerQuery.parse(raw) };
  if (source === "hackernews") return { source, query: HackerNewsQuery.parse(raw) };
  if (source === "weworkremotely") return { source, query: WeWorkRemotelyQuery.parse(raw) };
  throw new Error(`"${source}" can't be searched`);
}
