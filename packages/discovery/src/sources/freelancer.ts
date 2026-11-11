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

export function searchUrl(q: FreelancerQuery, offset: number): string {
  const p = new URLSearchParams({
    query: q.keywords,
    limit: String(Math.min(PAGE_SIZE, q.maxResults)),
    offset: String(offset),
    full_description: "true",
    job_details: "true",
    compact: "true",
    sort_field: "time_updated",
  });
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

export async function listFreelancer(q: FreelancerQuery, ctx: SourceContext): Promise<Listing[]> {
  const out: Listing[] = [];
  for (let offset = 0; offset < q.maxResults; offset += PAGE_SIZE) {
    if (offset > 0) await ctx.sleep(1000);
    const page = parseFreelancer(await getJson(ctx, searchUrl(q, offset)));
    out.push(...page);
    ctx.log(`Freelancer.com: ${out.length} projects so far`);
    if (page.length < PAGE_SIZE) break;
  }
  return out.slice(0, q.maxResults);
}
