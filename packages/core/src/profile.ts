import { z } from "zod";
import { IdMaker } from "./ids.ts";

/** Year-month, e.g. "2024-03". */
const YearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "expected YYYY-MM");

const Id = z.string().min(1);

/** CVs often write links without a scheme ("github.com/ada"); assume https. */
const Url = z
  .string()
  .trim()
  .transform((v) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`))
  .pipe(z.url());

export const Link = z.object({
  label: z.string().min(1),
  url: Url,
});

export const Bullet = z.object({
  id: Id,
  text: z.string().min(1),
  /** Skill names this bullet demonstrates. Tailoring may only attribute these skills to it. */
  skills: z.array(z.string()).default([]),
});
export type Bullet = z.infer<typeof Bullet>;

export const Experience = z.object({
  id: Id,
  company: z.string().min(1),
  title: z.string().min(1),
  location: z.string().optional(),
  start: YearMonth,
  /** Omitted while the role is current. */
  end: YearMonth.optional(),
  bullets: z.array(Bullet).default([]),
});
export type Experience = z.infer<typeof Experience>;

export const Project = z.object({
  id: Id,
  name: z.string().min(1),
  url: Url.optional(),
  description: z.string().default(""),
  bullets: z.array(Bullet).default([]),
  skills: z.array(z.string()).default([]),
});
export type Project = z.infer<typeof Project>;

export const Education = z.object({
  id: Id,
  institution: z.string().min(1),
  degree: z.string().min(1),
  field: z.string().optional(),
  start: YearMonth.optional(),
  end: YearMonth.optional(),
});
export type Education = z.infer<typeof Education>;

export const SkillLevel = z.enum(["basic", "intermediate", "advanced", "expert"]);

export const Skill = z.object({
  id: Id,
  name: z.string().min(1),
  category: z.string().optional(),
  level: SkillLevel.optional(),
  years: z.number().nonnegative().optional(),
  /** Alternative spellings that count as the same skill ("Postgres" for "PostgreSQL"). */
  aliases: z.array(z.string()).default([]),
});
export type Skill = z.infer<typeof Skill>;

export const Language = z.object({
  id: Id,
  name: z.string().min(1),
  level: z.string().min(1),
});

export const Certification = z.object({
  id: Id,
  name: z.string().min(1),
  issuer: z.string().optional(),
  date: YearMonth.optional(),
  url: Url.optional(),
});

/**
 * Standard answers for application forms ("Years of experience with React?",
 * "Do you need sponsorship?"). The apply worker matches form questions to these;
 * an unmatched required question stops the application instead of guessing.
 */
export const ScreeningAnswer = z.object({
  id: Id,
  question: z.string().min(1),
  answer: z.string().min(1),
  /** Extra phrasings that should match this answer. */
  aliases: z.array(z.string()).default([]),
});
export type ScreeningAnswer = z.infer<typeof ScreeningAnswer>;

export const Profile = z.object({
  basics: z.object({
    name: z.string().min(1),
    headline: z.string().default(""),
    email: z.email(),
    phone: z.string().optional(),
    location: z.string().optional(),
    links: z.array(Link).default([]),
    summary: z.string().default(""),
  }),
  experiences: z.array(Experience).default([]),
  projects: z.array(Project).default([]),
  education: z.array(Education).default([]),
  skills: z.array(Skill).default([]),
  languages: z.array(Language).default([]),
  certifications: z.array(Certification).default([]),
  screeningAnswers: z.array(ScreeningAnswer).default([]),
});
export type Profile = z.infer<typeof Profile>;
export type ProfileInput = z.input<typeof Profile>;

/** Every bullet in the profile, keyed by id, with where it lives. */
export function indexBullets(profile: Profile) {
  const index = new Map<string, { bullet: Bullet; ownerId: string; ownerSkills: string[] }>();
  for (const exp of profile.experiences) {
    for (const bullet of exp.bullets) index.set(bullet.id, { bullet, ownerId: exp.id, ownerSkills: [] });
  }
  for (const project of profile.projects) {
    for (const bullet of project.bullets) {
      index.set(bullet.id, { bullet, ownerId: project.id, ownerSkills: project.skills });
    }
  }
  return index;
}

/** Whole years of professional experience, from the earliest start to today. */
export function totalYearsOfExperience(profile: Profile, now = new Date()): number {
  const starts = profile.experiences.map((e) => e.start).sort();
  const first = starts[0];
  if (!first) return 0;
  const [y, m] = first.split("-").map(Number) as [number, number];
  const months = (now.getFullYear() - y) * 12 + (now.getMonth() + 1 - m);
  return Math.max(0, Math.floor(months / 12));
}

/**
 * Add every skill that a bullet or project names but the skills list lacks.
 * The tailoring validator only recognises listed skills, so an unlisted one
 * could never be backed up.
 */
export function withReferencedSkills(p: Profile): Profile {
  const known = new Set(p.skills.flatMap((s) => [s.name, ...s.aliases].map((n) => n.toLowerCase())));
  const ids = new IdMaker(allIds(p));
  const added: Skill[] = [];
  const referenced = [
    ...p.experiences.flatMap((e) => e.bullets.flatMap((b) => b.skills)),
    ...p.projects.flatMap((x) => [...x.skills, ...x.bullets.flatMap((b) => b.skills)]),
  ];
  for (const name of referenced) {
    if (known.has(name.toLowerCase())) continue;
    known.add(name.toLowerCase());
    added.push({ id: ids.make(name), name, aliases: [] });
  }
  return added.length ? { ...p, skills: [...p.skills, ...added] } : p;
}

/** Add skills by name, skipping any the profile already lists (by name or alias). */
export function addSkills(p: Profile, names: string[]): { profile: Profile; added: string[] } {
  const known = new Set(p.skills.flatMap((s) => [s.name, ...s.aliases].map((n) => n.toLowerCase())));
  const ids = new IdMaker(allIds(p));
  const added: Skill[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name || known.has(name.toLowerCase())) continue;
    known.add(name.toLowerCase());
    added.push({ id: ids.make(name), name, aliases: [] });
  }
  return { profile: added.length ? { ...p, skills: [...p.skills, ...added] } : p, added: added.map((s) => s.name) };
}

export function allIds(p: Profile): string[] {
  return [
    ...p.experiences.flatMap((e) => [e.id, ...e.bullets.map((b) => b.id)]),
    ...p.projects.flatMap((x) => [x.id, ...x.bullets.map((b) => b.id)]),
    ...[p.education, p.skills, p.languages, p.certifications, p.screeningAnswers].flatMap((xs) => xs.map((x) => x.id)),
  ];
}
