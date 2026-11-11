import type { LlmProvider } from "@jf/core/llm";
import { z } from "zod";
import { parseSearchQuery, type SearchQuery } from "./query.ts";

/**
 * Searches written for you from a plain description ("backend jobs in Buenos Aires or
 * remote, Node or Java, no senior roles"). The AI only fills in the same fields the
 * form has; every draft is validated like a saved search and shown for review before
 * anything is saved.
 */

/** What the AI returns per search: flat and fully required, so every provider's structured output can express it. */
const DraftOut = z.object({
  name: z.string().describe("Short name for the search, e.g. 'Backend Node Buenos Aires'"),
  source: z.enum(["linkedin", "greenhouse", "lever", "ashby"]),
  keywords: z.string().describe("LinkedIn only: what you'd type in LinkedIn's job search box. Empty for company boards."),
  location: z.string().describe("LinkedIn only: a place LinkedIn knows ('Argentina', 'Buenos Aires, Argentina', 'Latin America', 'Worldwide'), or empty for anywhere"),
  remote: z.boolean().describe("LinkedIn only: only remote postings"),
  postedWithin: z.enum(["day", "week", "month"]),
  boards: z.array(z.string()).describe("Company boards only: the companies' board slugs (jobs.lever.co/<slug>). Empty for LinkedIn."),
  titleInclude: z.array(z.string()).describe("A job title must contain one of these; empty for any"),
  titleExclude: z.array(z.string()).describe("A job title must contain none of these"),
  locationInclude: z.array(z.string()).describe("The job's location must contain one of these ('remote' also matches remote jobs); empty for anywhere"),
  remoteOnly: z.boolean(),
  maxAgeDays: z.number().int().nullable().describe("Skip postings older than this many days, or null"),
  minScore: z.number().int().describe("0-100: how well a job must match the profile to be applied to automatically"),
  intervalHours: z.number().int().describe("How often to run it, in hours (1-168)"),
  why: z.string().describe("One sentence: what this search covers, and anything the user should check"),
});

const DraftsOut = z.object({ searches: z.array(DraftOut).min(1).max(4) });

export interface SearchDraft {
  name: string;
  query: SearchQuery;
  minScore: number;
  intervalHours: number;
  why: string;
}

const SYSTEM = `You set up saved job searches for a job-search tool from the user's own description. Output one to four searches, as few as cover what they asked for.

How the tool searches:
- "linkedin": LinkedIn's public job search. keywords is the text typed in its search box (keep it short: a role and maybe one or two technologies; LinkedIn matches loosely). location is a place name LinkedIn understands, or empty for anywhere. remote limits it to remote postings. postedWithin: day, week or month. Each LinkedIn search has one keywords text and one location, so "Buenos Aires or remote" or two very different roles become separate searches.
- "greenhouse" / "lever" / "ashby": a list of specific companies' job boards, by slug. Only when the user names companies; then guess each slug (usually the company name in lowercase, no spaces) and say in "why" that the slugs should be checked.
- Filters run on every result before anything else: titleInclude (a title must contain one of these), titleExclude (none of these: use it for seniority or roles the user rules out, e.g. "senior", "lead", "sales"), locationInclude, remoteOnly, maxAgeDays.
- minScore (0-100) is how well a job must match the user's profile to be applied to automatically: 60 is the usual default; higher if the user wants to be selective, lower if they want volume.
- intervalHours: how often it runs; 6 is a sensible default, 1-3 for "check often".

Use only what the user asked for and the profile summary given; don't invent requirements. Leave fields empty rather than guessing. Write names and "why" in the user's language.`;

export async function draftSearches(
  llm: LlmProvider,
  description: string,
  context: { profile?: string; existing?: string[] } = {},
): Promise<SearchDraft[]> {
  const prompt = [
    `What the user wants:\n${description.trim()}`,
    context.profile ? `Their profile, for context:\n${context.profile}` : null,
    context.existing?.length ? `Searches they already have (don't repeat them): ${context.existing.join("; ")}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
  const res = await llm.generateObject({ task: "extract", system: SYSTEM, prompt, schema: DraftsOut, schemaName: "search_drafts", maxTokens: 3000 });
  // A draft that doesn't make a valid search (no keywords, no boards) is dropped, not saved half-made.
  const drafts = res.object.searches.flatMap((d) => {
    try {
      return [toDraft(d)];
    } catch {
      return [];
    }
  });
  if (!drafts.length) throw new Error("The AI couldn't turn that into a search; try naming the role and where.");
  return drafts;
}

const clean = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

function toDraft(d: z.infer<typeof DraftOut>): SearchDraft {
  const filters = {
    titleInclude: clean(d.titleInclude),
    titleExclude: clean(d.titleExclude),
    locationInclude: clean(d.locationInclude),
    remoteOnly: d.remoteOnly,
    ...(d.maxAgeDays && d.maxAgeDays > 0 ? { maxAgeDays: d.maxAgeDays } : {}),
  };
  // Validated exactly like a saved search, so a draft can always be saved as is.
  const query =
    d.source === "linkedin"
      ? parseSearchQuery("linkedin", { keywords: d.keywords, location: d.location, remote: d.remote, postedWithin: d.postedWithin, filters })
      : parseSearchQuery(d.source, { boards: clean(d.boards).map((b) => b.toLowerCase()), filters });
  return {
    name: d.name.trim() || "New search",
    query,
    minScore: Math.min(100, Math.max(0, Math.round(d.minScore))),
    intervalHours: Math.min(168, Math.max(1, Math.round(d.intervalHours))),
    why: d.why.trim(),
  };
}
