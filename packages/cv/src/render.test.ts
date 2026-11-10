import { baseCvDocument, Profile } from "@jf/core";
import { expect, it } from "vitest";
import { renderCvPdf } from "./index.ts";

it("renders a PDF from a profile", async () => {
  const profile = Profile.parse({
    basics: {
      name: "Ada Dev",
      headline: "Backend developer",
      email: "ada@example.com",
      location: "Córdoba, AR",
      links: [{ label: "GitHub", url: "https://github.com/ada" }],
      summary: "Backend developer.",
    },
    experiences: [
      { id: "a", company: "Acme", title: "Engineer", start: "2021-01", bullets: [{ id: "a1", text: "Did #things & $stuff_here" }] },
    ],
    skills: [{ id: "pg", name: "PostgreSQL", category: "Databases" }, { id: "ts", name: "TypeScript", category: "Languages" }],
    education: [{ id: "u", institution: "UNC", degree: "BSc", field: "Computer Science", start: "2016-03", end: "2021-12" }],
    languages: [{ id: "es", name: "Spanish", level: "Native" }],
  });
  const pdf = await renderCvPdf(baseCvDocument(profile));
  expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
}, 30_000);
