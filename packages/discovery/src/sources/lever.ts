import { z } from "zod";
import { htmlToText } from "../html.ts";
import { dateOrUndefined } from "./greenhouse.ts";
import { getJson, type Listing, type SourceContext } from "./types.ts";

const Posting = z.object({
  id: z.string(),
  text: z.string(),
  hostedUrl: z.string(),
  createdAt: z.number().optional(),
  workplaceType: z.string().optional(),
  categories: z.object({ location: z.string().optional(), allLocations: z.array(z.string()).optional() }).optional(),
  descriptionPlain: z.string().optional(),
  lists: z.array(z.object({ text: z.string(), content: z.string() })).optional(),
  additionalPlain: z.string().optional(),
});

export function parseLever(json: unknown, board: string): Listing[] {
  return z
    .array(Posting)
    .parse(json)
    .map((p) => ({
      source: "lever",
      externalId: `${board}:${p.id}`,
      url: p.hostedUrl,
      company: board,
      title: p.text.trim(),
      location: (p.categories?.allLocations?.length ? p.categories.allLocations.join(" / ") : p.categories?.location) || undefined,
      remote: p.workplaceType === "remote",
      postedAt: dateOrUndefined(p.createdAt),
      description: [
        p.descriptionPlain,
        ...(p.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`),
        p.additionalPlain,
      ]
        .filter(Boolean)
        .join("\n\n")
        .trim(),
    }));
}

export async function listLever(board: string, ctx: SourceContext): Promise<Listing[]> {
  return parseLever(await getJson(ctx, `https://api.lever.co/v0/postings/${encodeURIComponent(board)}?mode=json`), board);
}
