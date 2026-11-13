import { z } from "zod";
import type { LlmProvider } from "./llm/types.ts";
import { IdMaker } from "./ids.ts";
import { withReferencedSkills, type Profile } from "./profile.ts";

/**
 * LLM-facing shape for extracting a profile from an existing CV. No ids (we assign
 * them) and no format constraints (structured-output schemas stay simple); the result
 * is a draft the user reviews in the editor before it's validated as a Profile.
 */
const DraftBullet = z.object({
  text: z.string(),
  skills: z.array(z.string()).describe("Technologies/skills this bullet explicitly mentions"),
});
const nullableStr = z.string().nullable();

export const ProfileDraft = z.object({
  basics: z.object({
    name: z.string(),
    headline: z.string(),
    email: z.string(),
    phone: nullableStr,
    location: nullableStr,
    links: z.array(z.object({ label: z.string(), url: z.string() })),
    summary: z.string(),
  }),
  experiences: z.array(
    z.object({
      company: z.string(),
      title: z.string(),
      location: nullableStr,
      start: z.string().describe("YYYY-MM; use -01 when only the year is known"),
      end: nullableStr.describe("YYYY-MM, or null if current"),
      bullets: z.array(DraftBullet),
    }),
  ),
  projects: z.array(
    z.object({
      name: z.string(),
      url: nullableStr,
      description: z.string(),
      bullets: z.array(DraftBullet),
      skills: z.array(z.string()),
    }),
  ),
  education: z.array(
    z.object({
      institution: z.string(),
      degree: z.string(),
      field: nullableStr,
      start: nullableStr.describe("YYYY-MM"),
      end: nullableStr.describe("YYYY-MM"),
    }),
  ),
  skills: z.array(
    z.object({
      name: z.string().describe("Just the skill, without qualifiers: \"AWS\", not \"AWS (basic)\""),
      category: nullableStr,
      level: z.enum(["basic", "intermediate", "advanced", "expert"]).nullable().describe("Only if the CV states it"),
    }),
  ),
  languages: z.array(z.object({ name: z.string(), level: z.string() })),
  certifications: z.array(z.object({ name: z.string(), issuer: nullableStr, date: nullableStr })),
});
export type ProfileDraft = z.infer<typeof ProfileDraft>;

const IMPORT_SYSTEM = `You convert a CV or LinkedIn profile export into structured data.
Transcribe; don't improve. Keep every achievement as its own bullet, in the original wording and language. Don't invent, merge, or embellish anything, and leave fields empty or null when the source doesn't state them.
For each bullet, list only the skills/technologies it explicitly names. Put every skill mentioned anywhere into "skills", once, with a category such as "Languages", "Frameworks", "Databases", "Cloud", "Tools".`;

export async function importProfile(llm: LlmProvider, cvText: string): Promise<Profile> {
  const res = await llm.generateObject({
    task: "import",
    step: "import-cv",
    system: IMPORT_SYSTEM,
    prompt: `<cv>\n${cvText}\n</cv>`,
    schema: ProfileDraft,
    schemaName: "profile_draft",
  });
  return draftToProfile(res.object);
}

/** Assign stable, readable ids and drop nulls. Pure, so it's testable without an LLM. */
export function draftToProfile(d: ProfileDraft): Profile {
  const ids = new IdMaker();
  const opt = <T>(v: T | null) => v ?? undefined;
  const bullets = (owner: string, bs: ProfileDraft["experiences"][number]["bullets"]) =>
    bs.map((b) => ({ id: ids.child(owner), text: b.text, skills: b.skills }));
  const seen = new Set<string>();

  return withReferencedSkills({
    basics: { ...d.basics, phone: opt(d.basics.phone), location: opt(d.basics.location) },
    experiences: d.experiences.map((e) => {
      const id = ids.make(e.company);
      return { id, company: e.company, title: e.title, location: opt(e.location), start: e.start, end: opt(e.end), bullets: bullets(id, e.bullets) };
    }),
    projects: d.projects.map((p) => {
      const id = ids.make(p.name);
      return { id, name: p.name, url: opt(p.url), description: p.description, skills: p.skills, bullets: bullets(id, p.bullets) };
    }),
    education: d.education.map((e) => ({
      id: ids.make(e.institution),
      institution: e.institution,
      degree: e.degree,
      field: opt(e.field),
      start: opt(e.start),
      end: opt(e.end),
    })),
    skills: d.skills
      .filter((s) => !seen.has(s.name.toLowerCase()) && seen.add(s.name.toLowerCase()))
      .map((s) => ({ id: ids.make(s.name), name: s.name, category: opt(s.category), level: opt(s.level), aliases: [] })),
    languages: d.languages.map((l) => ({ id: ids.make(l.name), ...l })),
    certifications: d.certifications.map((c) => ({ id: ids.make(c.name), name: c.name, issuer: opt(c.issuer), date: opt(c.date) })),
    screeningAnswers: [],
  });
}
