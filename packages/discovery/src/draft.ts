import type { LlmProvider } from "@jf/core/llm";
import { z } from "zod";
import { Engagement } from "@jf/core";
import { parseSearchQuery, WWR_CATEGORIES, type SearchQuery } from "./query.ts";

/**
 * Searches written for you from a plain description ("backend jobs in Buenos Aires or
 * remote, Node or Java, no senior roles"). The AI only fills in the same fields the
 * form has; every draft is validated like a saved search and shown for review before
 * anything is saved.
 */

/** What the AI returns per search: flat and fully required, so every provider's structured output can express it. */
const DraftOut = z.object({
  name: z.string().describe("Short name for the search, e.g. 'Backend Node Buenos Aires'"),
  source: z.enum(["linkedin", "greenhouse", "lever", "ashby", "freelancer", "hackernews", "weworkremotely"]),
  keywords: z
    .string()
    .describe("LinkedIn / Freelancer.com: what you'd type in the search box. Hacker News: comma-separated words a post must mention. Empty otherwise."),
  jobTypes: z.array(z.enum(["full_time", "part_time", "contract", "temporary", "internship"])).describe("LinkedIn only: its Job type filter; empty for any"),
  projectTypes: z.array(z.enum(["fixed", "hourly"])).describe("Freelancer.com only: fixed-price and/or hourly projects; empty for both"),
  skills: z.array(z.string()).describe("Freelancer.com only: its skill tags, exact names ('Java', 'Spring Boot', 'React.js', 'Node.js', 'Typescript'); empty otherwise"),
  categories: z.array(z.enum(WWR_CATEGORIES)).describe("We Work Remotely only: category feeds to read"),
  location: z.string().describe("LinkedIn only: a place LinkedIn knows ('Argentina', 'Buenos Aires, Argentina', 'Latin America', 'Worldwide'), or empty for anywhere"),
  remote: z.boolean().describe("LinkedIn only: only remote postings"),
  postedWithin: z.enum(["day", "week", "month"]),
  boards: z.array(z.string()).describe("Company boards only: the companies' board slugs (jobs.lever.co/<slug>). Empty for LinkedIn."),
  titleInclude: z.array(z.string()).describe("A job title must contain one of these; empty for any"),
  titleExclude: z.array(z.string()).describe("A job title must contain none of these"),
  locationInclude: z.array(z.string()).describe("The job's location must contain one of these ('remote' also matches remote jobs); empty for anywhere"),
  remoteOnly: z.boolean(),
  maxAgeDays: z.number().int().nullable().describe("Skip postings older than this many days, or null"),
  engagement: z.array(Engagement).describe("Keep only these kinds of work; empty for any"),
  minPayUsd: z.number().nullable().describe("The least the user will work for, in USD per minPayPer, or null"),
  minPayPer: z.enum(["hour", "month", "year"]).describe("The period minPayUsd is stated in, as the user said it (a monthly wage is 'month')"),
  minProjectUsd: z.number().nullable().describe("Skip fixed-price projects with a budget under this many USD, or null"),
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
- "freelancer": Freelancer.com projects (freelance gigs with a budget that you bid on). skills are its skill tags (a project must have one): the way to search it, since its keyword search matches any single word of the text; pick the user's main technologies by Freelancer.com's names. Leave keywords empty, or one distinctive word. projectTypes picks fixed-price and/or hourly.
- "hackernews": the monthly Hacker News "Who is hiring?" thread; many posts are remote, contract or part-time. keywords is a comma-separated list of technologies or roles a post must mention one of (never words like "remote" or "contract": use the remoteOnly and engagement filters for those); empty reads every post. Every post is dated the day the thread opens (the start of the month), so don't set maxAgeDays on it.
- "weworkremotely": a remote-only job board, read by category (programming, full-stack-programming, back-end-programming, front-end-programming, devops-sysadmin).
- "greenhouse" / "lever" / "ashby": a list of specific companies' job boards, by slug. Only when the user names companies; then guess each slug (usually the company name in lowercase, no spaces) and say in "why" that the slugs should be checked.
- Filters run on every result before anything else: titleInclude (a title must contain one of these), titleExclude (none of these: use it for seniority or roles the user rules out, e.g. "senior", "lead", "sales"), locationInclude, remoteOnly, maxAgeDays, engagement (kinds of work to keep: full_time, part_time, contract, freelance, temporary, internship), minPayUsd with minPayPer (the user's minimum pay in the period they state it, e.g. 3000 per month; hourly rates and salaries are converted to compare) and minProjectUsd (a minimum fixed-price project budget); set them only when the user names a minimum.
- When the user wants work that isn't a regular job (freelance, contract, side work, part-time), cover it where it's found: freelancer for gigs, LinkedIn with jobTypes contract / part_time, and hackernews for contract and part-time roles; set engagement to match.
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
  const res = await llm.generateObject({ task: "extract", step: "draft-search", system: SYSTEM, prompt, schema: DraftsOut, schemaName: "search_drafts", maxTokens: 3000 });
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
    engagement: [...new Set(d.engagement)],
    ...(d.minPayUsd && d.minPayUsd > 0 ? { minPayUsd: d.minPayUsd, minPayPer: d.minPayPer } : {}),
    ...(d.minProjectUsd && d.minProjectUsd > 0 ? { minProjectUsd: d.minProjectUsd } : {}),
  };
  // Validated exactly like a saved search, so a draft can always be saved as is.
  const raw =
    d.source === "linkedin"
      ? { keywords: d.keywords, location: d.location, remote: d.remote, postedWithin: d.postedWithin, jobTypes: [...new Set(d.jobTypes)], filters }
      : d.source === "freelancer"
        ? { skills: clean(d.skills), keywords: d.keywords, projectTypes: [...new Set(d.projectTypes)], filters }
        : d.source === "hackernews"
          ? { keywords: clean(d.keywords.split(",")), filters }
          : d.source === "weworkremotely"
            ? { categories: [...new Set(d.categories)], filters }
            : { boards: clean(d.boards).map((b) => b.toLowerCase()), filters };
  const query = parseSearchQuery(d.source, raw);
  return {
    name: d.name.trim() || "New search",
    query,
    minScore: Math.min(100, Math.max(0, Math.round(d.minScore))),
    intervalHours: Math.min(168, Math.max(1, Math.round(d.intervalHours))),
    why: d.why.trim(),
  };
}
