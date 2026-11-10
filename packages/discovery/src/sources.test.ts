import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rejectReason } from "./filters.ts";
import { htmlToText } from "./html.ts";
import { LinkedInQuery, SearchFilters } from "./query.ts";
import { parseAshby } from "./sources/ashby.ts";
import { parseGreenhouse } from "./sources/greenhouse.ts";
import { parseLever } from "./sources/lever.ts";
import { listLinkedIn, parseApplyMethod, parseLinkedInJob, parseLinkedInSearch, searchUrl } from "./sources/linkedin.ts";
import { SourceError } from "./sources/types.ts";

// Real responses captured 2026-11-10 (trimmed), so parsers are tested against what the sites send.
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

describe("parsers", () => {
  it("Greenhouse: decodes the double-escaped HTML description", () => {
    const jobs = parseGreenhouse(JSON.parse(fixture("greenhouse.json")), "anthropic");
    expect(jobs).toHaveLength(3);
    const j = jobs[0]!;
    expect(j.externalId).toMatch(/^anthropic:\d+$/);
    expect(j.url).toMatch(/^https:\/\/job-boards\.greenhouse\.io\/anthropic\/jobs\//);
    expect(j.company).toBe("Anthropic");
    expect(j.postedAt).toBeInstanceOf(Date);
    expect(j.description).toContain("About Anthropic");
    expect(j.description).not.toMatch(/<\/?[a-z]+>|&lt;|&quot;/);
  });

  it("Lever: joins description, requirement lists and additional info", () => {
    const jobs = parseLever(JSON.parse(fixture("lever.json")), "spotify");
    expect(jobs).toHaveLength(3);
    expect(jobs[0]!.location).toBe("New York, NY");
    expect(jobs[0]!.description!.length).toBeGreaterThan(500);
    // Lever posts often write bullets as "•" paragraphs rather than <li>.
    expect(jobs[0]!.description).toMatch(/\n(- |• )/);
  });

  it("Ashby: reads remote flag and secondary locations", () => {
    const jobs = parseAshby(JSON.parse(fixture("ashby.json")), "linear");
    expect(jobs[0]).toMatchObject({ source: "ashby", company: "linear", remote: true, location: expect.stringContaining("Europe") });
    expect(jobs[0]!.description).toContain("At Linear");
  });

  it("LinkedIn: parses search cards and the job page", () => {
    const cards = parseLinkedInSearch(fixture("linkedin-search.html"));
    expect(cards).toHaveLength(10);
    expect(cards[0]).toMatchObject({
      externalId: "4489133999",
      url: "https://www.linkedin.com/jobs/view/4489133999/",
      title: "Senior Software Engineer - Rust - Backend - Pro",
      company: "Ink Foundation",
      location: "Argentina",
    });
    expect(cards[0]!.postedAt?.toISOString()).toBe("2026-11-09T00:00:00.000Z");
    const description = parseLinkedInJob(fixture("linkedin-job.html"));
    expect(description.length).toBeGreaterThan(300);
    expect(description).toMatch(/Seniority level: /);
  });

  it("LinkedIn: tells Easy Apply from company-site postings on the public page", () => {
    expect(parseApplyMethod(fixture("linkedin-job.html"))).toBe("offsite");
    const easy = '<button class="top-card-layout__cta top-card-layout__cta--primary btn-md btn-primary">Apply</button>';
    expect(parseApplyMethod(easy)).toBe("easy_apply");
    expect(parseApplyMethod("<main>No longer accepting applications</main>")).toBe("unknown");
  });

  it("LinkedIn: builds the guest search URL", () => {
    const url = new URL(searchUrl(LinkedInQuery.parse({ keywords: "backend developer", location: "Argentina", remote: true, postedWithin: "day" }), 20));
    expect(Object.fromEntries(url.searchParams)).toEqual({ keywords: "backend developer", location: "Argentina", f_TPR: "r86400", f_WT: "2", start: "20" });
  });
});

describe("filters", () => {
  const base = { source: "linkedin" as const, externalId: "1", url: "https://x.y", company: "Acme" };
  const f = (over: Partial<SearchFilters>) => SearchFilters.parse(over);

  it("title include/exclude are case-insensitive substrings", () => {
    const filters = f({ titleInclude: ["backend", "node"], titleExclude: ["intern", "lead"] });
    expect(rejectReason({ ...base, title: "Senior Backend Engineer" }, filters)).toBeNull();
    expect(rejectReason({ ...base, title: "Frontend Engineer" }, filters)).toBe("title not matching");
    expect(rejectReason({ ...base, title: "Backend Intern" }, filters)).toBe("excluded title");
  });

  it("location matches text, and 'remote' also matches remote-flagged jobs", () => {
    const filters = f({ locationInclude: ["Argentina", "remote"] });
    expect(rejectReason({ ...base, title: "x", location: "Buenos Aires, Argentina" }, filters)).toBeNull();
    expect(rejectReason({ ...base, title: "x", location: "Europe", remote: true }, filters)).toBeNull();
    expect(rejectReason({ ...base, title: "x", location: "New York, NY" }, filters)).toBe("other location");
  });

  it("drops old postings", () => {
    const now = new Date("2026-11-10");
    expect(rejectReason({ ...base, title: "x", postedAt: new Date("2026-10-01") }, f({ maxAgeDays: 14 }), now)).toBe("too old");
  });
});

it("htmlToText keeps list structure", () => {
  expect(htmlToText("<p>Hi</p><ul><li>One</li><li>Two</li></ul>")).toBe("Hi\n\n- One\n- Two");
});

describe("LinkedIn paging", () => {
  const page = fixture("linkedin-search.html");
  /** Answers the search pages with the fixture until `refuseFrom`, then 429. */
  const fakeFetch = (refuseFrom: number) => {
    let calls = 0;
    return (async () => (calls++ >= refuseFrom ? new Response("", { status: 429 }) : new Response(page))) as unknown as typeof fetch;
  };
  const ctx = (refuseFrom: number) => ({ fetch: fakeFetch(refuseFrom), log: () => {}, sleep: async () => {} });
  const q = LinkedInQuery.parse({ keywords: "software engineer", maxResults: 50 });

  it("keeps what was found when a later page is refused", async () => {
    const r = await listLinkedIn(q, ctx(2));
    expect(r.throttled).toBe(true);
    expect(r.listings.length).toBeGreaterThan(0);
  });

  it("throws when the first page is refused", async () => {
    await expect(listLinkedIn(q, ctx(0))).rejects.toBeInstanceOf(SourceError);
  });
});
