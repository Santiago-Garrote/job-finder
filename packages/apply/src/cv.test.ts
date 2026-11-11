import { Profile } from "@jf/core";
import { expect, it } from "vitest";
import { cvFingerprint, guessLang } from "./cv.ts";

const base = Profile.parse({
  basics: { name: "Ada Lovelace", email: "ada@example.com" },
  experiences: [{ id: "x", company: "X", title: "Dev", start: "2021-01", bullets: [{ id: "x-1", text: "Built Node.js services" }] }],
  skills: [{ id: "node", name: "Node.js" }],
});

it("a new tailored CV is only worth making when something that can be on the CV changed", () => {
  const fp = cvFingerprint(base);
  // Form answers and uploaded documents never appear on a CV.
  expect(cvFingerprint({ ...base, screeningAnswers: [{ id: "s", question: "Salary?", answer: "1500", aliases: [] }] })).toBe(fp);
  // Skills, experience and contact details do.
  expect(cvFingerprint({ ...base, skills: [...base.skills, { id: "git", name: "Git", aliases: [] }] })).not.toBe(fp);
  expect(cvFingerprint({ ...base, experiences: [{ ...base.experiences[0]!, title: "Senior Dev" }] })).not.toBe(fp);
  expect(cvFingerprint({ ...base, basics: { ...base.basics, phone: "+54 11 5555 5555" } })).not.toBe(fp);
});

it("guesses the CV language from the posting", () => {
  expect(guessLang("Buscamos un desarrollador con experiencia en Node para la empresa")).toBe("es");
  expect(guessLang("We are looking for a developer with experience in Node for our team")).toBe("en");
});
