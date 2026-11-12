import type { GenerateObjectRequest, LlmProvider } from "@jf/core/llm";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { draftSearches } from "./draft.ts";

const base = {
  keywords: "",
  location: "",
  remote: false,
  postedWithin: "week",
  boards: [],
  skills: [],
  titleInclude: [],
  titleExclude: [],
  locationInclude: [],
  remoteOnly: false,
  maxAgeDays: null,
  jobTypes: [],
  projectTypes: [],
  categories: [],
  engagement: [],
  minPayUsd: null,
  minPayPer: "month",
  minProjectUsd: null,
  minScore: 60,
  intervalHours: 6,
  why: "",
};

function fakeLlm(searches: object[]) {
  const seen: GenerateObjectRequest<z.ZodType>[] = [];
  const llm: LlmProvider = {
    name: "fake",
    model: "fake",
    async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>) {
      seen.push(req);
      return { object: req.schema.parse({ searches }) as z.infer<T>, provider: "fake", model: "fake", usage: {} };
    },
  };
  return { llm, seen };
}

describe("draftSearches", () => {
  it("turns the AI's answer into valid searches, cleaned and clamped", async () => {
    const { llm, seen } = fakeLlm([
      {
        ...base,
        name: "Backend Node Buenos Aires",
        source: "linkedin",
        keywords: "backend developer node",
        location: "Buenos Aires, Argentina",
        titleExclude: ["senior", " Senior ", "lead", ""],
        maxAgeDays: 14,
        minScore: 140,
        intervalHours: 0,
        why: "Node backend roles in Buenos Aires.",
      },
      { ...base, name: "Startups on Lever", source: "lever", boards: ["Mercadolibre", " belo "], why: "Check the slugs." },
    ]);
    const drafts = await draftSearches(llm, "backend node jobs in BA, no senior; also mercadolibre and belo", {
      profile: "Backend developer, Node.js",
      existing: ["General search"],
    });
    expect(seen[0]!.prompt).toContain("General search");
    expect(drafts).toHaveLength(2);
    const [li, lever] = drafts;
    expect(li).toMatchObject({ name: "Backend Node Buenos Aires", minScore: 100, intervalHours: 1 });
    expect(li!.query).toMatchObject({
      source: "linkedin",
      query: { keywords: "backend developer node", location: "Buenos Aires, Argentina", filters: { titleExclude: ["senior", "Senior", "lead"], maxAgeDays: 14 } },
    });
    expect(lever!.query).toMatchObject({ source: "lever", query: { boards: ["mercadolibre", "belo"] } });
  });

  it("drops a draft that isn't a valid search, and says so when none is", async () => {
    const one = await draftSearches(
      fakeLlm([
        { ...base, name: "Empty", source: "linkedin" },
        { ...base, name: "OK", source: "linkedin", keywords: "data engineer" },
      ]).llm,
      "x",
    );
    expect(one.map((d) => d.name)).toEqual(["OK"]);
    await expect(draftSearches(fakeLlm([{ ...base, name: "Empty", source: "ashby" }]).llm, "x")).rejects.toThrow(/couldn't turn that into a search/);
  });

  it("drafts freelance and contract searches with their own fields", async () => {
    const { llm } = fakeLlm([
      { ...base, name: "Node gigs", source: "freelancer", keywords: "node api", projectTypes: ["hourly", "hourly"], engagement: ["freelance"], minPayUsd: 30, minPayPer: "hour" },
      { ...base, name: "HN contracts", source: "hackernews", keywords: "node, typescript ,", engagement: ["contract", "part_time"] },
      { ...base, name: "LinkedIn contracts", source: "linkedin", keywords: "node", jobTypes: ["contract"], minProjectUsd: 0 },
    ]);
    const [gigs, hn, li] = await draftSearches(llm, "freelance or contract node work, at least $30/h");
    expect(gigs!.query).toMatchObject({ source: "freelancer", query: { keywords: "node api", projectTypes: ["hourly"], filters: { engagement: ["freelance"], minPayUsd: 30, minPayPer: "hour" } } });
    expect(hn!.query).toMatchObject({ source: "hackernews", query: { keywords: ["node", "typescript"], filters: { engagement: ["contract", "part_time"] } } });
    expect(li!.query).toMatchObject({ source: "linkedin", query: { jobTypes: ["contract"] } });
    expect(li!.query.query.filters.minProjectUsd).toBeUndefined();
  });
});
