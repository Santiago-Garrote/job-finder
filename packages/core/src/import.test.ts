import { expect, it } from "vitest";
import { IdMaker } from "./ids.ts";
import { draftToProfile } from "./import.ts";
import { Profile } from "./profile.ts";

it("assigns unique readable ids and registers bullet skills", () => {
  const input = draftToProfile({
    basics: { name: "Ada", headline: "", email: "ada@example.com", phone: null, location: null, links: [], summary: "" },
    experiences: [
      { company: "Acme Inc.", title: "Dev", location: null, start: "2021-01", end: null, bullets: [{ text: "Built APIs in Go", skills: ["Go"] }, { text: "Ran Postgres", skills: ["PostgreSQL"] }] },
      { company: "Acme Inc.", title: "Intern", location: null, start: "2020-01", end: "2020-06", bullets: [] },
    ],
    projects: [],
    education: [{ institution: "Universidad Nacional de Córdoba", degree: "BSc", field: null, start: null, end: null }],
    skills: [{ name: "Go", category: "Languages", level: null }],
    languages: [],
    certifications: [],
  });
  const p = Profile.parse(input);
  expect(p.experiences.map((e) => e.id)).toEqual(["acme-inc", "acme-inc-1"]);
  expect(p.experiences[0]!.bullets.map((b) => b.id)).toEqual(["acme-inc-b1", "acme-inc-b2"]);
  expect(p.education[0]!.id).toBe("universidad-nacional-de-cordoba");
  expect(p.skills.map((s) => s.name)).toEqual(["Go", "PostgreSQL"]);
});

it("IdMaker avoids existing ids", () => {
  const ids = new IdMaker(["go"]);
  expect(ids.make("Go")).toBe("go-1");
});

it("withReferencedSkills lists skills named only in bullets, matching aliases case-insensitively", async () => {
  const { withReferencedSkills } = await import("./profile.ts");
  const p = Profile.parse({
    basics: { name: "A", email: "a@example.com" },
    experiences: [{ id: "x", company: "X", title: "Dev", start: "2020-01", bullets: [{ id: "x-b1", text: "t", skills: ["postgres", "Spring Boot"] }] }],
    skills: [{ id: "pg", name: "PostgreSQL", aliases: ["Postgres"] }],
  });
  expect(withReferencedSkills(p).skills.map((s) => [s.id, s.name])).toEqual([["pg", "PostgreSQL"], ["spring-boot", "Spring Boot"]]);
});

it("addSkills skips names and aliases already listed", async () => {
  const { addSkills } = await import("./profile.ts");
  const p = Profile.parse({ basics: { name: "A", email: "a@example.com" }, skills: [{ id: "pg", name: "PostgreSQL", aliases: ["Postgres"] }] });
  const r = addSkills(p, ["postgres", "Git", " git ", "Unit testing"]);
  expect(r.added).toEqual(["Git", "Unit testing"]);
  expect(r.profile.skills.map((s) => s.id)).toEqual(["pg", "git", "unit-testing"]);
});

it("accepts links without a scheme", () => {
  const p = Profile.parse({ basics: { name: "A", email: "a@example.com", links: [{ label: "GitHub", url: "github.com/ada" }] } });
  expect(p.basics.links[0]!.url).toBe("https://github.com/ada");
  expect(() => Profile.parse({ basics: { name: "A", email: "a@example.com", links: [{ label: "x", url: "not a url" }] } })).toThrow();
});
