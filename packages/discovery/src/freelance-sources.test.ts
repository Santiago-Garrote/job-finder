import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectEngagement, hourlyUsd, parsePay } from "./engagement.ts";
import { rejectReason } from "./filters.ts";
import { FreelancerQuery, LinkedInQuery, SearchFilters } from "./query.ts";
import { parseFreelancer, searchUrl as freelancerUrl } from "./sources/freelancer.ts";
import { parseHackerNews, parseHeader, pickThreads } from "./sources/hackernews.ts";
import { parseEmploymentType, parseLinkedInSearch, searchUrl as linkedInUrl } from "./sources/linkedin.ts";
import { parseWeWorkRemotely } from "./sources/weworkremotely.ts";

// Real responses captured 2026-11-11 (trimmed).
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

describe("engagement and pay from short text", () => {
  it("reads kinds of work, several at once", () => {
    expect(detectEngagement("Full-time or part-time, contract or hire")).toEqual(["full_time", "part_time", "contract"]);
    expect(detectEngagement("Freelance")).toEqual(["freelance"]);
    expect(detectEngagement("Contrato B2B, medio tiempo")).toEqual(["part_time", "contract"]);
    expect(detectEngagement("Senior Backend Engineer")).toEqual([]);
  });

  it("reads stated pay and converts it to USD", () => {
    expect(parsePay("$55 - $75/hr")).toEqual({ period: "hour", currency: "USD", min: 55, max: 75, minUsd: 55, maxUsd: 75 });
    expect(parsePay("$65k to $100k")).toMatchObject({ period: "year", min: 65000, max: 100000 });
    expect(parsePay("€5,000/month (full-time)")).toMatchObject({ period: "month", currency: "EUR", min: 5000, minUsd: 5500 });
    expect(parsePay("up to £90k + up to 1% equity")).toMatchObject({ period: "year", currency: "GBP", min: 90000 });
    expect(parsePay("$175,000 - $300,000")).toMatchObject({ period: "year", min: 175000, max: 300000 });
    expect(parsePay("REMOTE (US)")).toBeUndefined();
  });

  it("compares pay as USD per hour", () => {
    expect(hourlyUsd(parsePay("$96k")!)).toBe(50);
    expect(hourlyUsd(parsePay("$40/hour")!)).toBe(40);
  });
});

describe("engagement and pay filters", () => {
  const base = { source: "freelancer" as const, externalId: "1", url: "https://x.y", company: "c", title: "t" };
  const f = (over: Partial<SearchFilters>) => SearchFilters.parse(over);

  it("keeps the kinds of work asked for, and postings that don't say", () => {
    const filters = f({ engagement: ["contract", "freelance"] });
    expect(rejectReason({ ...base, engagement: ["full_time", "contract"] }, filters)).toBeNull();
    expect(rejectReason({ ...base, engagement: [] }, filters)).toBeNull();
    expect(rejectReason({ ...base, engagement: ["full_time"] }, filters)).toBe("other kind of work");
  });

  it("drops low rates and small budgets, keeps unstated pay", () => {
    const filters = f({ minPayUsd: 30, minPayPer: "hour", minProjectUsd: 500 });
    expect(rejectReason({ ...base, pay: parsePay("$15-25/hr") }, filters)).toBe("pays too little");
    expect(rejectReason({ ...base, pay: parsePay("$120k") }, filters)).toBeNull();
    expect(rejectReason({ ...base, pay: { period: "project", currency: "USD", min: 100, max: 300, minUsd: 100, maxUsd: 300 } }, filters)).toBe(
      "budget too small",
    );
    expect(rejectReason(base, filters)).toBeNull();
  });

  it("compares a monthly minimum with hourly rates and salaries", () => {
    const filters = f({ minPayUsd: 3000 });
    expect(filters.minPayPer).toBe("month");
    expect(rejectReason({ ...base, pay: parsePay("$15/hr") }, filters)).toBe("pays too little");
    expect(rejectReason({ ...base, pay: parsePay("$25/hr") }, filters)).toBeNull();
    expect(rejectReason({ ...base, pay: parsePay("$30k") }, filters)).toBe("pays too little");
    expect(rejectReason({ ...base, pay: parsePay("€5,000/month") }, filters)).toBeNull();
  });
});

describe("Freelancer.com", () => {
  it("parses projects with budgets converted to USD", () => {
    const jobs = parseFreelancer(JSON.parse(fixture("freelancer.json")));
    expect(jobs).toHaveLength(4);
    const hourly = jobs.find((j) => j.pay?.period === "hour")!;
    expect(hourly).toMatchObject({ source: "freelancer", remote: true, engagement: ["freelance"], pay: { currency: "USD", min: 25, max: 50 } });
    expect(hourly.url).toMatch(/^https:\/\/www\.freelancer\.com\/projects\/[\w-]+\/[\w-]+/);
    expect(hourly.description).toMatch(/Skills: .*React Native/);
    const eur = jobs.find((j) => j.pay?.currency === "EUR")!;
    expect(eur.pay!.period).toBe("project");
    expect(eur.pay!.maxUsd!).toBeGreaterThan(eur.pay!.max!);
  });

  it("builds the search URL", () => {
    const url = new URL(freelancerUrl(FreelancerQuery.parse({ keywords: "node api", projectTypes: ["hourly"], languages: ["EN"] }), 50));
    expect(url.searchParams.get("query")).toBe("node api");
    expect(url.searchParams.getAll("project_types[]")).toEqual(["hourly"]);
    expect(url.searchParams.getAll("languages[]")).toEqual(["en"]);
    expect(url.searchParams.get("offset")).toBe("50");
    const bySkill = new URL(freelancerUrl(FreelancerQuery.parse({ skills: ["Java", "React.js"] }), 0, [7, 759]));
    expect(bySkill.searchParams.has("query")).toBe(false);
    expect(bySkill.searchParams.getAll("jobs[]")).toEqual(["7", "759"]);
    expect(() => FreelancerQuery.parse({})).toThrow(/at least one skill or some keywords/);
  });
});

describe("Hacker News", () => {
  it("picks this month's hiring thread", () => {
    const threads = pickThreads(JSON.parse(fixture("hackernews-stories.json")), new Date("2026-11-11"));
    expect(threads).toEqual([{ id: "50338728", title: "Ask HN: Who is hiring? (November 2026)" }]);
    expect(pickThreads(JSON.parse(fixture("hackernews-stories.json")), new Date("2027-03-01"))).toEqual([]);
  });

  it("splits a header line into its parts", () => {
    expect(parseHeader("SadServers | Software Engineer | REMOTE (Canada) | Part-time or Contract  | $55 - $75/hr | https://sadservers.com")).toMatchObject({
      company: "SadServers",
      role: "Software Engineer",
      location: "REMOTE (Canada)",
      engagement: ["part_time", "contract"],
      pay: { period: "hour", min: 55, max: 75 },
    });
    expect(parseHeader("Synteq | Growth Lead & Systems Administrator | Austin, TX | REMOTE (US) | Full-time")).toMatchObject({
      role: "Growth Lead & Systems Administrator",
      location: "Austin, TX · REMOTE (US)",
      engagement: ["full_time"],
    });
    expect(parseHeader("OpenTrain AI | REMOTE (US) | Backend Engineer, AI Coding Task Design | Part-time")).toMatchObject({
      role: "Backend Engineer, AI Coding Task Design",
      location: "REMOTE (US)",
    });
  });

  it("turns comments into postings, filtered by keywords", () => {
    const thread = JSON.parse(fixture("hackernews-thread.json"));
    const all = parseHackerNews(thread);
    expect(all.length).toBeGreaterThanOrEqual(8);
    const sad = all.find((j) => j.company === "SadServers")!;
    expect(sad).toMatchObject({ url: "https://news.ycombinator.com/item?id=50341345", remote: true, engagement: ["part_time", "contract"] });
    expect(sad.description).not.toMatch(/<p>|&#x2F;/);
    expect(parseHackerNews(thread, ["linux"]).map((j) => j.company)).toContain("SadServers");
    expect(parseHackerNews(thread, ["cobol mainframe"])).toEqual([]);
  });
});

it("We Work Remotely: parses the category feed", () => {
  const jobs = parseWeWorkRemotely(fixture("weworkremotely.xml"));
  expect(jobs).toHaveLength(4);
  expect(jobs[1]).toMatchObject({ source: "weworkremotely", company: "Proxify AB", title: "Senior Fullstack Developer (React.js / Node.js)", remote: true });
  expect(jobs[0]!.description).toContain("SAP");
  expect(jobs[0]!.description).not.toMatch(/&lt;|<p>/);
});

describe("LinkedIn job types", () => {
  it("asks LinkedIn for the job types", () => {
    const url = new URL(linkedInUrl(LinkedInQuery.parse({ keywords: "node", jobTypes: ["contract", "part_time"] }), 0));
    expect(url.searchParams.get("f_JT")).toBe("C,P");
  });

  it("reads the employment type from the job page", () => {
    expect(parseEmploymentType(fixture("linkedin-job.html"))).toEqual(["full_time"]);
    const cards = parseLinkedInSearch(fixture("linkedin-search.html"), false, ["contract"]);
    expect(cards[0]!.engagement).toEqual(["contract"]);
  });
});
