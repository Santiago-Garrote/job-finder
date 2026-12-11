import type { Engagement } from "@jf/core";
import type { FreelancerQuery, LinkedInQuery, SearchFilters, SearchQuery, WeWorkRemotelyQuery } from "@jf/discovery";

/** The search form's state, and how it maps to and from a saved query. Shared by the form, the edit page and AI drafts. */

export type Source = SearchQuery["source"];
export type BoardSource = "greenhouse" | "lever" | "ashby";

export const SOURCE_LABEL: Record<string, string> = {
  linkedin: "LinkedIn",
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  freelancer: "Freelancer.com",
  hackernews: "Hacker News",
  weworkremotely: "We Work Remotely",
};

export const ENGAGEMENT_LABEL: Record<Engagement, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  freelance: "Freelance",
  temporary: "Temporary",
  internship: "Internship",
};

export interface SearchFormValue {
  id?: string;
  /** New searches: the hunt it's created in (none = the first hunt). */
  huntId?: string;
  name: string;
  source: Source;
  intervalHours: number;
  enabled: boolean;
  autoApply: boolean;
  minScore: number;
  linkedin: Omit<LinkedInQuery, "filters">;
  freelancer: Omit<FreelancerQuery, "filters">;
  hackernews: { keywords: string[] };
  weworkremotely: Omit<WeWorkRemotelyQuery, "filters">;
  boards: string[];
  filters: SearchFilters;
}

export const EMPTY_SEARCH: SearchFormValue = {
  name: "",
  source: "linkedin",
  intervalHours: 6,
  enabled: true,
  autoApply: true,
  minScore: 60,
  linkedin: { keywords: "", location: "", remote: false, postedWithin: "week", maxResults: 50, jobTypes: [] },
  freelancer: { skills: [], keywords: "", projectTypes: [], languages: [], maxResults: 50 },
  hackernews: { keywords: [] },
  weworkremotely: { categories: ["programming"] },
  boards: [],
  filters: { titleInclude: [], titleExclude: [], locationInclude: [], remoteOnly: false, engagement: [], minPayPer: "month" },
};

/** Form fields for a saved (or drafted) query; everything else stays at its default. */
export function formValueFromQuery(q: SearchQuery, base: SearchFormValue = EMPTY_SEARCH): SearchFormValue {
  const v: SearchFormValue = { ...base, source: q.source, filters: q.query.filters };
  if (q.source === "linkedin") {
    const { filters: _, ...li } = q.query;
    v.linkedin = li;
  } else if (q.source === "freelancer") {
    const { filters: _, ...fl } = q.query;
    v.freelancer = fl;
  } else if (q.source === "hackernews") v.hackernews = { keywords: q.query.keywords };
  else if (q.source === "weworkremotely") v.weworkremotely = { categories: q.query.categories };
  else v.boards = q.query.boards;
  return v;
}

/** The query to save for the form's source. */
export function queryFromFormValue(v: SearchFormValue): unknown {
  const filters = v.filters;
  switch (v.source) {
    case "linkedin":
      return { ...v.linkedin, filters };
    case "freelancer":
      return { ...v.freelancer, filters };
    case "hackernews":
      return { ...v.hackernews, filters };
    case "weworkremotely":
      return { ...v.weworkremotely, filters };
    default:
      return { boards: v.boards, filters };
  }
}
