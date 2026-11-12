import { describe, expect, it } from "vitest";
import type { JobRequirements } from "../job.ts";
import { Profile } from "../profile.ts";
import { tailoredCvDocument } from "./document.ts";
import type { TailorPlan } from "./plan.ts";
import { unbackedClaims, validateTailorPlan } from "./validate.ts";

const profile = Profile.parse({
  basics: { name: "Ada Dev", headline: "Backend developer", email: "ada@example.com", summary: "Backend developer." },
  experiences: [
    {
      id: "acme",
      company: "Acme",
      title: "Backend Engineer",
      start: "2021-01",
      bullets: [
        { id: "acme-1", text: "Cut API latency by 40% by adding a Redis cache", skills: ["Redis"] },
        { id: "acme-2", text: "Migrated billing from MySQL to PostgreSQL", skills: ["PostgreSQL", "MySQL"] },
        { id: "acme-3", text: "Mentored two junior developers" },
      ],
    },
    {
      id: "beta",
      company: "Beta",
      title: "Intern",
      start: "2020-01",
      end: "2020-12",
      bullets: [{ id: "beta-1", text: "Built internal dashboards in React", skills: ["React"] }],
    },
  ],
  projects: [{ id: "cli", name: "jf-cli", description: "A CLI", skills: ["Rust"], bullets: [{ id: "cli-1", text: "Wrote a fast CLI" }] }],
  skills: [
    { id: "pg", name: "PostgreSQL", aliases: ["Postgres"] },
    { id: "redis", name: "Redis" },
    { id: "react", name: "React" },
    { id: "rust", name: "Rust" },
  ],
});

const req: JobRequirements = {
  seniority: "mid",
  mustHave: ["Kubernetes", "PostgreSQL", "Kafka"],
  niceToHave: ["Go"],
  keywords: ["fintech"],
  yearsExperience: 3,
  spokenLanguages: ["English"],
  engagement: [],
  summary: "Backend role",
};

const basePlan: TailorPlan = {
  headline: "Backend engineer (PostgreSQL, Redis)",
  summary: "Backend engineer with 6 years of experience in PostgreSQL and Redis.",
  experiences: [
    { id: "acme", bulletIds: ["acme-2", "acme-1"] },
    { id: "beta", bulletIds: ["beta-1"] },
  ],
  projectIds: ["cli"],
  skillIds: ["pg", "redis"],
  rewrites: [],
};

const now = new Date("2026-06-01");
const run = (patch: Partial<TailorPlan>) => validateTailorPlan(profile, { ...basePlan, ...patch }, req, now);

describe("validateTailorPlan", () => {
  it("accepts a plan grounded in the profile untouched", () => {
    const { plan, issues } = run({});
    expect(issues).toEqual([]);
    expect(plan).toEqual(basePlan);
  });

  it("keeps a rewrite that only rephrases", () => {
    const rewrites = [{ bulletId: "acme-2", text: "Moved the billing system from MySQL onto Postgres" }];
    const { plan, issues } = run({ rewrites });
    expect(issues).toEqual([]);
    expect(plan.rewrites).toEqual(rewrites);
  });

  it("drops a rewrite that adds a job keyword the bullet doesn't back", () => {
    const { plan, issues } = run({
      rewrites: [{ bulletId: "acme-2", text: "Migrated billing from MySQL to PostgreSQL on Kubernetes" }],
    });
    expect(plan.rewrites).toEqual([]);
    expect(issues).toContainEqual({ kind: "new_term", at: "acme-2", detail: "Kubernetes" });
  });

  it("drops a rewrite that moves a real skill onto the wrong bullet", () => {
    const { issues, plan } = run({ rewrites: [{ bulletId: "acme-3", text: "Mentored two junior React developers" }] });
    expect(plan.rewrites).toEqual([]);
    expect(issues.map((i) => i.detail)).toContain("React");
  });

  it("drops a rewrite that inflates numbers", () => {
    const { issues, plan } = run({ rewrites: [{ bulletId: "acme-1", text: "Cut API latency by 60% with a Redis cache" }] });
    expect(plan.rewrites).toEqual([]);
    expect(issues).toContainEqual({ kind: "new_number", at: "acme-1", detail: "60" });
  });

  it("does not treat the English word 'go' as the Go language", () => {
    const { issues } = run({ rewrites: [{ bulletId: "acme-3", text: "Mentored two junior developers to go faster" }] });
    expect(issues).toEqual([]);
  });

  it("falls back to the profile summary when it claims missing skills", () => {
    const { plan, issues } = run({ summary: "Backend engineer experienced with Kafka and PostgreSQL." });
    expect(plan.summary).toBe(profile.basics.summary);
    expect(issues).toContainEqual({ kind: "new_term", at: "summary", detail: "Kafka" });
  });

  it("rejects a summary inflating years of experience", () => {
    const { plan } = run({ summary: "Backend engineer with 10 years of experience." });
    expect(plan.summary).toBe(profile.basics.summary);
  });

  it("removes unknown and foreign ids, restores omitted experiences", () => {
    const { plan, issues } = run({
      experiences: [{ id: "acme", bulletIds: ["acme-1", "beta-1", "ghost"] }, { id: "nope", bulletIds: [] }],
      projectIds: ["cli", "ghost-project"],
      skillIds: ["pg", "kafka"],
    });
    expect(plan.experiences).toEqual([
      { id: "acme", bulletIds: ["acme-1"] },
      { id: "beta", bulletIds: ["beta-1"] },
    ]);
    expect(plan.projectIds).toEqual(["cli"]);
    expect(plan.skillIds).toEqual(["pg"]);
    expect(issues.map((i) => i.kind).sort()).toEqual(
      ["foreign_bullet", "missing_experience", "unknown_id", "unknown_id", "unknown_id", "unknown_id"].sort(),
    );
  });

  it("builds a document from the validated plan only", () => {
    const { plan } = run({ rewrites: [{ bulletId: "acme-2", text: "Moved billing from MySQL to PostgreSQL" }] });
    const doc = tailoredCvDocument(profile, plan);
    expect(doc.experiences[0]!.bullets).toEqual([
      "Moved billing from MySQL to PostgreSQL",
      "Cut API latency by 40% by adding a Redis cache",
    ]);
    expect(doc.skills.map((s) => s.name)).toEqual(["PostgreSQL", "Redis"]);
  });
});

describe("real-run false positives", () => {
  const p = Profile.parse({
    basics: { name: "L", email: "l@example.com", summary: "Backend developer." },
    experiences: [
      {
        id: "mf",
        company: "Mercado Fintech",
        title: "Backend Developer",
        start: "2022-03",
        bullets: [{ id: "mf-1", text: "Built payment reconciliation services in Node.js", skills: ["Node.js"] }],
      },
    ],
    skills: [{ id: "aws", name: "AWS (basic)" }, { id: "node", name: "Node.js" }],
  });
  const r: JobRequirements = { ...req, mustHave: ["AWS", "Node.js"], keywords: ["payments"] };
  const plan: TailorPlan = { ...basePlan, experiences: [{ id: "mf", bulletIds: ["mf-1"] }], projectIds: [], skillIds: [] };

  it("accepts a skill whose profile name carries a qualifier", () => {
    const { issues } = validateTailorPlan(p, { ...plan, summary: "Backend developer using Node.js and AWS." }, r, now);
    expect(issues.filter((i) => i.at === "summary")).toEqual([]);
  });

  it("matches singular/plural against profile text", () => {
    const { issues } = validateTailorPlan(p, { ...plan, headline: "Backend developer · payments" }, r, now);
    expect(issues.filter((i) => i.at === "headline")).toEqual([]);
  });
});

describe("unbackedClaims", () => {
  const now = new Date("2026-01-01");
  const check = (text: string, opts: { terms?: string[]; numbers?: string[] } = {}) =>
    unbackedClaims(profile, text, { at: "proposal", now, ...opts }).map((i) => i.detail);

  it("passes text built from the profile", () => {
    expect(check("I cut API latency by 40% with a Redis cache and work daily with Postgres.", { terms: ["PostgreSQL"] })).toEqual([]);
  });

  it("flags a skill the job asks for that the profile doesn't show", () => {
    expect(check("I have built Kafka pipelines on PostgreSQL.", { terms: ["Kafka", "PostgreSQL"] })).toEqual(["Kafka"]);
  });

  it("lets the text quote the job's figures, but never as years", () => {
    expect(check("I can deliver the 3 screens in 10 days for 500.", { numbers: ["3", "10", "500"] })).toEqual([]);
    expect(check("With 8 years of experience I can do it.", { numbers: ["8"] })).toEqual(["8 years"]);
    expect(check("Tengo 15 años de experiencia.")).toEqual(["15"]);
  });
});
