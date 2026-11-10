import { z } from "zod";
import { dateOrUndefined } from "./greenhouse.ts";
import { getJson, type Listing, type SourceContext } from "./types.ts";

const Response = z.object({
  jobs: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      jobUrl: z.string(),
      location: z.string().nullish(),
      secondaryLocations: z.array(z.object({ location: z.string() })).nullish(),
      isRemote: z.boolean().nullish(),
      workplaceType: z.string().nullish(),
      publishedAt: z.string().nullish(),
      descriptionPlain: z.string().nullish(),
      isListed: z.boolean().nullish(),
    }),
  ),
});

export function parseAshby(json: unknown, board: string): Listing[] {
  return Response.parse(json)
    .jobs.filter((j) => j.isListed !== false)
    .map((j) => ({
      source: "ashby",
      externalId: `${board}:${j.id}`,
      url: j.jobUrl,
      company: board,
      title: j.title.trim(),
      location: [j.location, ...(j.secondaryLocations ?? []).map((s) => s.location)].filter(Boolean).join(" / ") || undefined,
      remote: j.isRemote === true || j.workplaceType === "Remote",
      postedAt: dateOrUndefined(j.publishedAt),
      description: j.descriptionPlain ?? undefined,
    }));
}

export async function listAshby(board: string, ctx: SourceContext): Promise<Listing[]> {
  return parseAshby(await getJson(ctx, `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board)}`), board);
}
