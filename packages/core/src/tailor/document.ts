import type { Profile } from "../profile.ts";
import type { TailorPlan } from "./plan.ts";

/** Fully resolved CV content, ready for a renderer. Contains only profile data (plus validated rewrites). */
export interface CvDocument {
  basics: Profile["basics"];
  experiences: {
    company: string;
    title: string;
    location?: string;
    start: string;
    end?: string;
    bullets: string[];
  }[];
  projects: { name: string; url?: string; description: string; bullets: string[] }[];
  skills: { name: string; category?: string }[];
  education: Profile["education"];
  languages: Profile["languages"];
  certifications: Profile["certifications"];
}

/** The base CV: everything in the profile, in profile order. */
export function baseCvDocument(profile: Profile): CvDocument {
  return {
    basics: profile.basics,
    experiences: profile.experiences.map((e) => ({ ...e, bullets: e.bullets.map((b) => b.text) })),
    projects: profile.projects.map((p) => ({ ...p, bullets: p.bullets.map((b) => b.text) })),
    skills: profile.skills,
    education: profile.education,
    languages: profile.languages,
    certifications: profile.certifications,
  };
}

/** Apply an already-validated plan. Ids are assumed valid (see `validateTailorPlan`). */
export function tailoredCvDocument(profile: Profile, plan: TailorPlan): CvDocument {
  const rewrite = new Map(plan.rewrites.map((r) => [r.bulletId, r.text]));
  const text = (b: { id: string; text: string }) => rewrite.get(b.id) ?? b.text;
  const pick = <T extends { id: string }>(items: T[], ids: string[]) =>
    ids.flatMap((id) => items.find((i) => i.id === id) ?? []);

  const bulletsFor = new Map(plan.experiences.map((e) => [e.id, e.bulletIds]));
  return {
    basics: { ...profile.basics, headline: plan.headline, summary: plan.summary },
    experiences: profile.experiences.map((e) => ({
      ...e,
      bullets: pick(e.bullets, bulletsFor.get(e.id) ?? e.bullets.map((b) => b.id)).map(text),
    })),
    projects: pick(profile.projects, plan.projectIds).map((p) => ({ ...p, bullets: p.bullets.map(text) })),
    skills: pick(profile.skills, plan.skillIds),
    education: profile.education,
    languages: profile.languages,
    certifications: profile.certifications,
  };
}
