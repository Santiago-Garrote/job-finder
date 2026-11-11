import type { Engagement } from "@jf/core";
import * as cheerio from "cheerio";
import { detectEngagement } from "../engagement.ts";
import { looksRemote } from "../filters.ts";
import { htmlToText } from "../html.ts";
import type { LinkedInQuery } from "../query.ts";
import { dateOrUndefined } from "./greenhouse.ts";
import { SourceError, type Listing, type SourceContext } from "./types.ts";

/**
 * LinkedIn's public (logged-out) job search pages. No account is used, so discovery
 * can't get your LinkedIn account restricted. Requests are spaced out; a 429/999
 * response stops the run and pauses LinkedIn (see backoff.ts).
 */
const BASE = "https://www.linkedin.com/jobs-guest/jobs/api";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const POSTED = { day: "r86400", week: "r604800", month: "r2592000" } as const;
const PAGE_SIZE = 10;
const JOB_TYPE = { full_time: "F", part_time: "P", contract: "C", temporary: "T", internship: "I" } as const;

export function searchUrl(q: LinkedInQuery, start: number): string {
  const p = new URLSearchParams({ keywords: q.keywords, f_TPR: POSTED[q.postedWithin], start: String(start) });
  if (q.location) p.set("location", q.location);
  // Cards don't say whether a job is remote, so "remote only" has to be asked of LinkedIn itself.
  if (q.remote || q.filters.remoteOnly) p.set("f_WT", "2");
  if (q.jobTypes.length) p.set("f_JT", q.jobTypes.map((t) => JOB_TYPE[t]).join(","));
  return `${BASE}/seeMoreJobPostings/search?${p}`;
}

/** `engagement`: what the search asked LinkedIn for, when it's a single job type (cards don't say). */
export function parseLinkedInSearch(html: string, remoteSearch = false, engagement: Engagement[] = []): Listing[] {
  const $ = cheerio.load(html);
  return $("[data-entity-urn^='urn:li:jobPosting:']")
    .toArray()
    .map((el) => {
      const card = $(el);
      const id = card.attr("data-entity-urn")!.split(":").pop()!;
      const location = card.find(".job-search-card__location").text().trim() || undefined;
      return {
        source: "linkedin" as const,
        externalId: id,
        url: `https://www.linkedin.com/jobs/view/${id}/`,
        company: card.find(".base-search-card__subtitle").text().trim(),
        title: card.find(".base-search-card__title").text().trim(),
        location,
        remote: remoteSearch || looksRemote(location),
        engagement,
        postedAt: dateOrUndefined(card.find("time").attr("datetime")),
      };
    })
    .filter((l) => l.title && l.company);
}

export type ApplyMethod = "easy_apply" | "offsite" | "unknown";

/**
 * Whether the posting uses Easy Apply or sends you to the company's site. The public
 * page marks offsite applies on its Apply button; any other Apply button is Easy Apply.
 * A wrong guess is corrected the first time an application opens the job.
 */
export function parseApplyMethod(html: string): ApplyMethod {
  if (/offsite-apply-icon|apply-link-offsite/.test(html)) return "offsite";
  if (/top-card-layout__cta--primary|easy apply|solicitud sencilla/i.test(html)) return "easy_apply";
  return "unknown";
}

/** Description plus the "Seniority level / Employment type" criteria list. */
export function parseLinkedInJob(html: string): string {
  const $ = cheerio.load(html);
  const body = htmlToText($(".show-more-less-html__markup").html() ?? "");
  const criteria = $(".description__job-criteria-item")
    .toArray()
    .map((el) => `${$(el).find(".description__job-criteria-subheader").text().trim()}: ${$(el).find(".description__job-criteria-text").text().trim()}`)
    .filter((line) => !line.startsWith(":"));
  return [body, criteria.join("\n")].filter(Boolean).join("\n\n");
}

/** The page's "Employment type" criterion ("Contract", "Part-time"), as engagements. */
export function parseEmploymentType(html: string): Engagement[] {
  const $ = cheerio.load(html);
  const item = $(".description__job-criteria-item")
    .toArray()
    .find((el) => /employment type|tipo de empleo/i.test($(el).find(".description__job-criteria-subheader").text()));
  return item ? detectEngagement($(item).find(".description__job-criteria-text").text()) : [];
}

async function getHtml(ctx: SourceContext, url: string): Promise<{ status: number; html: string }> {
  const res = await ctx.fetch(url, { headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9,es;q=0.8" } });
  if (res.status === 429 || res.status === 999) throw new SourceError(`LinkedIn is throttling requests (HTTP ${res.status})`, true);
  // Past the last page LinkedIn answers 400; that's the normal end of results, not an error.
  if (res.status === 400 || res.status === 404) return { status: res.status, html: "" };
  if (!res.ok) throw new SourceError(`HTTP ${res.status} from LinkedIn`);
  return { status: res.status, html: await res.text() };
}

/** A human-ish pause between requests. */
const pause = (ctx: SourceContext) => ctx.sleep(3000 + Math.random() * 4000);

/**
 * Pages through the search. A refusal after the first page keeps what was already
 * found (`throttled: true`); a refusal on the first page throws.
 */
export async function listLinkedIn(q: LinkedInQuery, ctx: SourceContext): Promise<{ listings: Listing[]; throttled: boolean }> {
  const seen = new Map<string, Listing>();
  let throttled = false;
  for (let start = 0; start < q.maxResults; start += PAGE_SIZE) {
    if (start > 0) await pause(ctx);
    let res: { status: number; html: string };
    try {
      res = await getHtml(ctx, searchUrl(q, start));
    } catch (e) {
      if (!(e instanceof SourceError && e.throttled) || !seen.size) throw e;
      ctx.log(`LinkedIn refused page ${start / PAGE_SIZE + 1}; keeping the ${seen.size} postings found so far`);
      throttled = true;
      break;
    }
    const { status, html } = res;
    const page = parseLinkedInSearch(html, q.remote || q.filters.remoteOnly, q.jobTypes.length === 1 ? [...q.jobTypes] : []);
    if (!page.length) {
      // An empty *first* page is worth surfacing: a real "no results", or LinkedIn
      // answering with something we can't parse (blocked, layout change).
      if (start === 0) {
        const why = status !== 200 ? `HTTP ${status}` : html.length > 2000 ? "a page with no job cards" : "an empty page";
        ctx.log(`LinkedIn returned ${why} for this search`);
        if (status !== 200 || html.length > 2000) throw new SourceError(`LinkedIn returned ${why}; check the search or try again later`);
      }
      break;
    }
    for (const l of page) seen.set(l.externalId, l);
    ctx.log(`LinkedIn: ${seen.size} postings so far`);
  }
  return { listings: [...seen.values()].slice(0, q.maxResults), throttled };
}

/** The job page: its description and how it's applied to. */
export async function describeLinkedIn(
  externalId: string,
  ctx: SourceContext,
): Promise<{ description: string; applyMethod: ApplyMethod; engagement: Engagement[] }> {
  await pause(ctx);
  const { html } = await getHtml(ctx, `${BASE}/jobPosting/${externalId}`);
  return { description: parseLinkedInJob(html), applyMethod: parseApplyMethod(html), engagement: parseEmploymentType(html) };
}
