import { z } from "zod";
import { looksRemote } from "../filters.ts";
import { htmlToText } from "../html.ts";
import { getJson, type Listing, type SourceContext } from "./types.ts";

const Response = z.object({
  jobs: z.array(
    z.object({
      id: z.number(),
      title: z.string(),
      absolute_url: z.string(),
      company_name: z.string().optional(),
      location: z.object({ name: z.string() }).nullish(),
      content: z.string().nullish(),
      first_published: z.string().nullish(),
      updated_at: z.string().nullish(),
    }),
  ),
});

export function parseGreenhouse(json: unknown, board: string): Listing[] {
  return Response.parse(json).jobs.map((j) => ({
    source: "greenhouse",
    externalId: `${board}:${j.id}`,
    url: j.absolute_url,
    company: j.company_name || board,
    title: j.title.trim(),
    location: j.location?.name,
    remote: looksRemote(j.location?.name),
    postedAt: dateOrUndefined(j.first_published ?? j.updated_at),
    description: j.content ? htmlToText(j.content) : undefined,
  }));
}

export async function listGreenhouse(board: string, ctx: SourceContext): Promise<Listing[]> {
  return parseGreenhouse(await getJson(ctx, `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs?content=true`), board);
}

export function dateOrUndefined(v: string | number | null | undefined): Date | undefined {
  if (v == null) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}
