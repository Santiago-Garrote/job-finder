import { z } from "zod";
import { withUsd } from "../engagement.ts";
import type { FreelancerQuery } from "../query.ts";
import { dateOrUndefined } from "./greenhouse.ts";
import { getJson, type Listing, type SourceContext } from "./types.ts";

/**
 * Freelancer.com's public project search (no account needed to read it). Every
 * project is freelance work with a stated budget, fixed or hourly.
 */
const BASE = "https://www.freelancer.com/api/projects/0.1/projects/active/";
const SKILLS = "https://www.freelancer.com/api/projects/0.1/jobs/";
const PAGE_SIZE = 50;

const Project = z.object({
  id: z.number(),
  title: z.string(),
  seo_url: z.string(),
  description: z.string().nullish(),
  preview_description: z.string().nullish(),
  type: z.enum(["fixed", "hourly"]),
  currency: z.object({ code: z.string(), exchange_rate: z.number().nullish() }),
  budget: z.object({ minimum: z.number().nullish(), maximum: z.number().nullish() }).nullish(),
  jobs: z.array(z.object({ name: z.string() })).nullish(),
  hourly_project_info: z.object({ commitment: z.object({ hours: z.number().nullish(), interval: z.string().nullish() }).nullish() }).nullish(),
  bid_stats: z.object({ bid_count: z.number().nullish(), bid_avg: z.number().nullish() }).nullish(),
  bidperiod: z.number().nullish(),
  language: z.string().nullish(),
  time_submitted: z.number().nullish(),
  location: z.object({ country: z.object({ name: z.string().nullish() }).nullish() }).nullish(),
});
const Response = z.object({ result: z.object({ projects: z.array(Project), total_count: z.number().nullish() }) });

/** Skill names → Freelancer.com's ids, for its jobs[] filter. */
export function skillsUrl(names: string[]): string {
  const p = new URLSearchParams();
  for (const n of names) p.append("job_names[]", n);
  return `${SKILLS}?${p}`;
}

export function searchUrl(q: FreelancerQuery, offset: number, skillIds: number[] = []): string {
  const p = new URLSearchParams({
    ...(q.keywords ? { query: q.keywords } : {}),
    limit: String(Math.min(PAGE_SIZE, q.maxResults)),
    offset: String(offset),
    full_description: "true",
    job_details: "true",
    compact: "true",
    sort_field: "time_updated",
  });
  for (const id of skillIds) p.append("jobs[]", String(id));
  for (const t of q.projectTypes) p.append("project_types[]", t);
  for (const l of q.languages) p.append("languages[]", l.toLowerCase());
  return `${BASE}?${p}`;
}

export function parseFreelancer(json: unknown): Listing[] {
  return Response.parse(json).result.projects.map((p) => {
    const skills = (p.jobs ?? []).map((j) => j.name);
    const commitment = p.hourly_project_info?.commitment;
    const facts = [
      `Budget: ${p.budget?.minimum ?? "?"}–${p.budget?.maximum ?? "?"} ${p.currency.code}${p.type === "hourly" ? " per hour" : " fixed price"}`,
      commitment?.hours ? `Commitment: ${commitment.hours} hours per ${commitment.interval ?? "week"}` : null,
      p.bid_stats?.bid_count != null ? `Bids so far: ${p.bid_stats.bid_count}` : null,
      skills.length ? `Skills: ${skills.join(", ")}` : null,
    ].filter(Boolean);
    return {
      source: "freelancer" as const,
      externalId: String(p.id),
      url: `https://www.freelancer.com/projects/${p.seo_url}`,
      // Freelancer.com doesn't show clients' names before you're hired.
      company: "Freelancer.com client",
      title: p.title.trim(),
      location: p.location?.country?.name || "Remote",
      remote: true,
      engagement: ["freelance" as const],
      pay: withUsd(
        { period: p.type === "hourly" ? "hour" : "project", currency: p.currency.code, min: p.budget?.minimum ?? null, max: p.budget?.maximum ?? null },
        p.currency.exchange_rate ?? undefined,
      ),
      postedAt: dateOrUndefined(p.time_submitted ? p.time_submitted * 1000 : undefined),
      description: [(p.description || p.preview_description || "").trim(), facts.join("\n")].filter(Boolean).join("\n\n"),
    };
  });
}

const Skills = z.object({ result: z.array(z.object({ id: z.number(), name: z.string() })) });

export async function listFreelancer(q: FreelancerQuery, ctx: SourceContext): Promise<Listing[]> {
  let skillIds: number[] = [];
  if (q.skills.length) {
    const known = Skills.parse(await getJson(ctx, skillsUrl(q.skills))).result;
    const missing = q.skills.filter((s) => !known.some((k) => k.name.toLowerCase() === s.toLowerCase()));
    if (missing.length) ctx.log(`Freelancer.com has no skill named ${missing.map((m) => `"${m}"`).join(", ")}`);
    if (!known.length) throw new Error("None of the search's skills exist on Freelancer.com; check their names on a project page.");
    skillIds = known.map((k) => k.id);
  }
  const out: Listing[] = [];
  for (let offset = 0; offset < q.maxResults; offset += PAGE_SIZE) {
    if (offset > 0) await ctx.sleep(1000);
    const page = parseFreelancer(await getJson(ctx, searchUrl(q, offset, skillIds)));
    out.push(...page);
    ctx.log(`Freelancer.com: ${out.length} projects so far`);
    if (page.length < PAGE_SIZE) break;
  }
  return out.slice(0, q.maxResults);
}
