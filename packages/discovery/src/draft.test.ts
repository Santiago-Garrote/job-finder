import type { GenerateObjectRequest, LlmProvider } from "@jf/core/llm";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { draftSearches, planSearches, type PlannedSearch } from "./draft.ts";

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

describe("planSearches", () => {
  const existing: PlannedSearch[] = [
    { id: "s1", name: "Contract worldwide", source: "linkedin", enabled: true, autoApply: true, minScore: 65, intervalHours: 6, query: {}, stats: "49 applications, 22 senior" },
    {
      id: "s2",
      name: "Junior LatAm",
      source: "linkedin",
      enabled: true,
      autoApply: true,
      minScore: 55,
      intervalHours: 6,
      query: { keywords: "Junior Software Engineer", location: "Latin America", remote: true, postedWithin: "week", filters: { titleExclude: ["Senior"] } },
      stats: "32 applications, 0 senior",
    },
  ];
  const planLlm = (object: object) => {
    const seen: GenerateObjectRequest<z.ZodType>[] = [];
    const llm: LlmProvider = {
      name: "fake",
      model: "fake",
      async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>) {
        seen.push(req);
        return { object: req.schema.parse(object) as z.infer<T>, provider: "fake", model: "fake", usage: {} };
      },
    };
    return { llm, seen };
  };
  const junior = { ...base, name: "Junior Backend", source: "linkedin", keywords: "junior backend", titleExclude: ["senior", "lead"] };

  it("keeps valid changes to real searches and drops the rest", async () => {
    const { llm, seen } = planLlm({
      reply: "Borro la de contratos y ajusto la junior.",
      changes: [
        { action: "delete", searchId: "s1", search: null, edits: [], autoApply: false, why: "Mostly senior roles" },
        {
          action: "update",
          searchId: "s2",
          search: null,
          edits: [
            { field: "titleExclude", value: "[\"Senior\",\"Sr\",\"Lead\"]" },
            { field: "minScore", value: "60" },
          ],
          autoApply: true,
          why: "Exclude senior",
        },
        { action: "create", searchId: null, search: { ...junior, name: "New" }, edits: [], autoApply: true, why: "More reach" },
        { action: "delete", searchId: "nope", search: null, edits: [], autoApply: false, why: "Not one of theirs" },
        { action: "update", searchId: "s2", search: null, edits: [], autoApply: true, why: "No settings" },
        { action: "create", searchId: null, search: { ...base, name: "Empty", source: "linkedin" }, edits: [], autoApply: true, why: "Invalid: no keywords" },
      ],
    });
    const plan = await planSearches(llm, [{ role: "user", content: "Solo junior" }], { searches: existing });
    expect(plan.reply).toBe("Borro la de contratos y ajusto la junior.");
    expect(plan.changes.map((c) => `${c.action}:${"searchId" in c ? c.searchId : c.draft.name}`)).toEqual(["delete:s1", "update:s2", "create:New"]);
    // An edit changes only what it names; the rest of the search stays as it was.
    const edit = plan.changes[1]!;
    if (edit.action !== "update") throw new Error("expected an update");
    expect(edit.draft.minScore).toBe(60);
    expect(edit.draft.query).toMatchObject({ source: "linkedin", query: { keywords: "Junior Software Engineer", location: "Latin America", filters: { titleExclude: ["Senior", "Sr", "Lead"] } } });
    // The model sees each search with its id, settings and stats, and the conversation.
    expect(seen[0]!.prompt).toContain("id s1");
    expect(seen[0]!.prompt).toContain("22 senior");
    expect(seen[0]!.prompt).toContain("User: Solo junior");
  });
});
