import { containsTerm } from "@jf/core";
import { z } from "zod";
import { detectEngagement, parsePay } from "../engagement.ts";
import { htmlToText } from "../html.ts";
import type { HackerNewsQuery } from "../query.ts";
import { dateOrUndefined } from "./greenhouse.ts";
import { getJson, type Listing, type SourceContext } from "./types.ts";

/**
 * Hacker News' monthly hiring threads, read through the Algolia HN API. Each top-level
 * comment is one posting, by convention headed "Company | Role | Location | REMOTE |
 * Full-time / Contract | Pay". The "Freelancer? Seeking freelancer?" thread is read too
 * while it's still posted.
 */
const API = "https://hn.algolia.com/api/v1";
const THREAD = /^Ask HN: (Who is hiring\?|Freelancer\? Seeking freelancer\?)/i;
/** A thread stays open about a month; older ones are mostly filled. */
const THREAD_MAX_AGE_DAYS = 40;

const Stories = z.object({ hits: z.array(z.object({ objectID: z.string(), title: z.string(), created_at: z.string() })) });
const Comment = z.object({ id: z.number(), author: z.string().nullish(), text: z.string().nullish(), created_at: z.string().nullish() });
const Thread = z.object({ id: z.number(), title: z.string().nullish(), children: z.array(Comment) });

/** The newest thread of each kind posted within the last 40 days. */
export function pickThreads(json: unknown, now = new Date()): { id: string; title: string }[] {
  const seen = new Set<string>();
  const out: { id: string; title: string }[] = [];
  for (const h of Stories.parse(json).hits) {
    const kind = h.title.match(THREAD)?.[1]?.toLowerCase();
    if (!kind || seen.has(kind)) continue;
    if (now.getTime() - new Date(h.created_at).getTime() > THREAD_MAX_AGE_DAYS * 86_400_000) continue;
    seen.add(kind);
    out.push({ id: h.objectID, title: h.title });
  }
  return out;
}

const WORKPLACE = /\b(remote|onsite|on-site|hybrid|in[- ]office|anywhere|worldwide)\b/i;
/** "Austin, TX", "London, UK (hybrid)": ends in a state or country code. */
const PLACE = /,\s*[A-Z]{2}\s*(\(.*)?$/;
const isLocation = (s: string) => WORKPLACE.test(s) || PLACE.test(s);

/** Company, role, location, engagement and pay from the header line's "|" segments. */
export function parseHeader(header: string) {
  const parts = header.split("|").map((s) => s.trim()).filter(Boolean);
  const [company = "", ...rest] = parts;
  const engagement = [...new Set(rest.flatMap((s) => detectEngagement(s)))];
  const pay = rest.map((s) => parsePay(s)).find(Boolean);
  const location = rest.filter((s) => isLocation(s) && !detectEngagement(s).length && !parsePay(s));
  const role = rest.find((s) => !isLocation(s) && !detectEngagement(s).length && !parsePay(s) && !/^https?:|^www\./i.test(s));
  return { company, role, location: location.join(" · ") || undefined, engagement, pay };
}

export function parseHackerNews(json: unknown, keywords: string[] = []): Listing[] {
  const thread = Thread.parse(json);
  return thread.children.flatMap((c) => {
    if (!c.text) return [];
    const text = htmlToText(c.text);
    // Whole terms, so "node" doesn't match "REVNODE" (see containsTerm).
    if (keywords.length && !keywords.some((k) => containsTerm(text, k))) return [];
    // The header is the first paragraph; some posts run it straight into the body.
    const header = htmlToText(c.text.split(/<p>/i)[0] ?? "").split("\n")[0]!.slice(0, 400);
    const h = parseHeader(header);
    if (!h.company) return [];
    return [
      {
        source: "hackernews" as const,
        externalId: String(c.id),
        url: `https://news.ycombinator.com/item?id=${c.id}`,
        company: h.company.slice(0, 200),
        title: (h.role ?? "Open roles").slice(0, 200),
        location: h.location,
        remote: /\bremote\b/i.test(h.location ?? ""),
        engagement: h.engagement,
        pay: h.pay,
        postedAt: dateOrUndefined(c.created_at),
        description: text,
      },
    ];
  });
}

export async function listHackerNews(q: HackerNewsQuery, ctx: SourceContext): Promise<Listing[]> {
  const threads = pickThreads(await getJson(ctx, `${API}/search_by_date?tags=story,author_whoishiring&hitsPerPage=10`));
  if (!threads.length) ctx.log("No hiring thread from the last 40 days");
  const out: Listing[] = [];
  for (const t of threads) {
    const found = parseHackerNews(await getJson(ctx, `${API}/items/${t.id}`), q.keywords);
    ctx.log(`${t.title}: ${found.length} posts${q.keywords.length ? " mentioning your keywords" : ""}`);
    out.push(...found);
  }
  return out;
}
