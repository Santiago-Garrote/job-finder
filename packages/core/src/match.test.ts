import { expect, it } from "vitest";
import { requirementCoverage } from "./match.ts";
import { Profile } from "./profile.ts";

it("scores coverage with must-haves weighted higher", () => {
  const profile = Profile.parse({
    basics: { name: "A", email: "a@example.com" },
    experiences: [{ id: "x", company: "X", title: "Dev", start: "2020-01", bullets: [{ id: "x1", text: "Deployed services with Docker" }] }],
    skills: [{ id: "pg", name: "PostgreSQL", aliases: ["Postgres"] }],
  });
  const { matches, score } = requirementCoverage(profile, {
    seniority: "mid",
    mustHave: ["Postgres", "Kubernetes"],
    niceToHave: ["Docker"],
    keywords: [],
    yearsExperience: null,
    spokenLanguages: [],
    engagement: [],
    summary: "",
  });
  expect(matches.map((m) => m.coveredBy)).toEqual(["PostgreSQL", null, "experience"]);
  expect(score).toBe(Math.round((4 / 7) * 100));
});
