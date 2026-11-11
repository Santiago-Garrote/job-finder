import { describe, expect, it } from "vitest";
import { computeMetrics, type MetricsApplication, type MetricsEvent, type MetricsJob } from "./metrics.ts";

const now = new Date(2026, 10, 11, 15, 0);
const daysAgo = (n: number, hour = 12) => new Date(2026, 10, 11 - n, hour, 0);

const job = (id: string, over: Partial<MetricsJob> = {}): MetricsJob => ({
  id,
  source: "linkedin",
  applyMethod: "easy_apply",
  matchScore: 70,
  minScore: 60,
  ...over,
});
const sent = (id: string, jobId: string, at: Date, cv: string | null = "tailored"): MetricsApplication => ({
  id,
  jobId,
  status: "submitted",
  submittedAt: at,
  cv,
});
const ev = (applicationId: string, type: string, at: Date): MetricsEvent => ({ applicationId, type, at });

describe("computeMetrics", () => {
  const jobs = [
    job("j1", { matchScore: 90 }),
    job("j2", { applyMethod: "offsite", source: "linkedin", matchScore: 65 }),
    job("j3", { source: "greenhouse", applyMethod: "offsite", matchScore: 40 }),
    job("j4", { matchScore: 50 }), // found, not a match, never applied
    job("j5", { matchScore: null }),
  ];
  const applications: MetricsApplication[] = [
    sent("a1", "j1", daysAgo(10)),
    sent("a2", "j2", daysAgo(3)),
    sent("a3", "j3", daysAgo(0), "base"),
    { id: "a4", jobId: "j4", status: "needs_attention", submittedAt: null, cv: null },
    { id: "a5", jobId: "j5", status: "dry_run", submittedAt: null, cv: null },
  ];
  const events = [
    ev("a1", "received", daysAgo(10, 13)), // automatic: not a reply
    ev("a1", "interview", daysAgo(6)), // replied after 4 days
    ev("a2", "rejected", daysAgo(1)), // replied after 2 days
  ];
  const m = computeMetrics({ jobs, applications, events }, { now });

  it("counts the funnel: found → matched → applied → replied → interview → offer", () => {
    expect(m.funnel.map((s) => [s.key, s.count])).toEqual([
      ["discovered", 5],
      ["matched", 2],
      ["applied", 3],
      ["replied", 2],
      ["interview", 1],
      ["offer", 0],
    ]);
  });

  it("the flow keeps every job and application on one path, stage to stage", () => {
    const links = Object.fromEntries(m.flow.links.map((l) => [`${l.source}>${l.target}`, l.value]));
    expect(links).toEqual({
      "found>matched": 2,
      "found>unmatched": 2,
      "found>unscored": 1,
      "matched>applied": 2,
      "unmatched>applied": 1,
      "applied>replied": 2,
      "applied>waiting": 1,
      "replied>interview": 1,
      "replied>rejected": 1,
      "interview>interviewing": 1,
    });
    expect(m.flow.nodes.map((n) => n.id)).not.toContain("offer");
  });

  it("splits reply and interview rates by route, source, score and CV", () => {
    expect(m.byRoute).toEqual([
      { label: "Easy Apply", applied: 1, replied: 1, interviews: 1 },
      { label: "Company site", applied: 2, replied: 1, interviews: 0 },
    ]);
    expect(m.bySource.map((r) => [r.label, r.applied])).toEqual([
      ["LinkedIn", 2],
      ["Greenhouse", 1],
    ]);
    expect(m.byScore.map((r) => [r.label, r.applied, r.replied])).toEqual([
      ["80–100", 1, 1],
      ["60–79", 1, 1],
      ["Below 60", 1, 0],
    ]);
    expect(m.byCv.map((r) => [r.label, r.applied])).toEqual([
      ["Tailored CV", 2],
      ["Base CV", 1],
    ]);
  });

  it("an automatic confirmation isn't a reply; the median counts days to the first real one", () => {
    expect(m.medianDaysToReply).toBe(3); // 4 and 2 days
    expect(m.waiting).toBe(1); // a3
  });

  it("per day covers the last 14 days, ending today", () => {
    expect(m.perDay).toHaveLength(14);
    expect(m.perDay.at(-1)).toEqual({ day: "2026-11-11", sent: 1 });
    expect(m.perDay.find((d) => d.day === "2026-11-01")?.sent).toBe(1);
    expect(m.perDay.reduce((n, d) => n + d.sent, 0)).toBe(3);
  });

  it("health counts only attempts that ended", () => {
    expect(m.health).toEqual([
      { label: "Easy Apply", sent: 1, needsYou: 1, failed: 0, applyYourself: 0 },
      { label: "Company site", sent: 2, needsYou: 0, failed: 0, applyYourself: 0 },
    ]);
  });

  it("no reply after waiting counts separately from still waiting", () => {
    const r = computeMetrics(
      { jobs: [job("j")], applications: [sent("a", "j", daysAgo(40))], events: [ev("a", "ghosted", daysAgo(10))] },
      { now },
    );
    expect(r.noReply).toBe(1);
    expect(r.waiting).toBe(0);
    expect(r.medianDaysToReply).toBeNull();
  });
});
