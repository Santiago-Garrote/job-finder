import * as cheerio from "cheerio";
import { detectEngagement } from "../engagement.ts";
import { htmlToText } from "../html.ts";
import type { WeWorkRemotelyQuery } from "../query.ts";
import { dateOrUndefined } from "./greenhouse.ts";
import { SourceError, type Listing, type SourceContext } from "./types.ts";

/** We Work Remotely's category RSS feeds. Every job is remote; the region says from where. */
export const feedUrl = (category: string) => `https://weworkremotely.com/categories/remote-${category}-jobs.rss`;

export function parseWeWorkRemotely(xml: string): Listing[] {
  const $ = cheerio.load(xml, { xml: true });
  return $("item")
    .toArray()
    .flatMap((el) => {
      const item = $(el);
      const link = item.find("link").text().trim() || item.find("guid").text().trim();
      // Titles are "Company: Role".
      const [company, ...role] = item.find("title").text().split(": ");
      if (!link || !company || !role.length) return [];
      const title = role.join(": ").trim();
      return [
        {
          source: "weworkremotely" as const,
          externalId: link.replace(/^https?:\/\/weworkremotely\.com\/remote-jobs\//, ""),
          url: link,
          company: company.trim(),
          title,
          location: item.find("region").text().trim() || "Remote",
          remote: true,
          engagement: detectEngagement(title),
          postedAt: dateOrUndefined(item.find("pubDate").text().trim() || undefined),
          description: htmlToText(item.find("description").text()),
        },
      ];
    });
}

export async function listWeWorkRemotely(q: WeWorkRemotelyQuery, ctx: SourceContext): Promise<Listing[]> {
  const seen = new Map<string, Listing>();
  for (const category of q.categories) {
    const res = await ctx.fetch(feedUrl(category), { headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) job-finder", accept: "application/rss+xml" } });
    if (res.status === 429) throw new SourceError("rate limited by We Work Remotely", true);
    if (!res.ok) throw new SourceError(`HTTP ${res.status} from We Work Remotely (${category})`);
    const found = parseWeWorkRemotely(await res.text());
    ctx.log(`${category}: ${found.length} jobs`);
    for (const l of found) seen.set(l.externalId, l);
  }
  return [...seen.values()];
}
