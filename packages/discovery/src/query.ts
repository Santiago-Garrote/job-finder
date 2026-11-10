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
  filters: SearchFilters.default(SearchFilters.parse({})),
});
export type LinkedInQuery = z.infer<typeof LinkedInQuery>;

export const DISCOVERY_SOURCES = ["linkedin", "greenhouse", "lever", "ashby"] as const;
export type DiscoverySource = (typeof DISCOVERY_SOURCES)[number];

export type SearchQuery =
  | { source: "linkedin"; query: LinkedInQuery }
  | { source: "greenhouse" | "lever" | "ashby"; query: BoardsQuery };

export function parseSearchQuery(source: string, raw: unknown): SearchQuery {
  if (source === "linkedin") return { source, query: LinkedInQuery.parse(raw) };
  if (source === "greenhouse" || source === "lever" || source === "ashby") return { source, query: BoardsQuery.parse(raw) };
  throw new Error(`"${source}" can't be searched`);
}
