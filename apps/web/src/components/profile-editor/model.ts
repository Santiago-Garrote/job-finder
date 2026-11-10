import { IdMaker, type Profile, type ProfileInput } from "@jf/core";

/**
 * Editor state has the shape of a parsed Profile (all lists present) but is not
 * validated: it can hold half-typed or invalid values until the user saves.
 */
export type Draft = Profile;

export function toDraft(input: ProfileInput | null): Draft {
  const p = input ?? ({ basics: { name: "", email: "" } } as ProfileInput);
  const bullets = (bs: { id: string; text: string; skills?: string[] }[] | undefined) =>
    (bs ?? []).map((b) => ({ ...b, skills: b.skills ?? [] }));
  return {
    basics: { headline: "", summary: "", ...p.basics, links: p.basics.links ?? [] },
    experiences: (p.experiences ?? []).map((e) => ({ ...e, bullets: bullets(e.bullets) })),
    projects: (p.projects ?? []).map((x) => ({
      ...x,
      description: x.description ?? "",
      skills: x.skills ?? [],
      bullets: bullets(x.bullets),
    })),
    education: p.education ?? [],
    skills: (p.skills ?? []).map((s) => ({ ...s, aliases: s.aliases ?? [] })),
    languages: p.languages ?? [],
    certifications: p.certifications ?? [],
    screeningAnswers: (p.screeningAnswers ?? []).map((a) => ({ ...a, aliases: a.aliases ?? [] })),
  };
}

/** Ids already in use anywhere in the draft, so new items never collide. */
export function idMaker(d: Draft): IdMaker {
  const all = [
    ...d.experiences.flatMap((e) => [e.id, ...e.bullets.map((b) => b.id)]),
    ...d.projects.flatMap((p) => [p.id, ...p.bullets.map((b) => b.id)]),
    ...d.education.map((x) => x.id),
    ...d.skills.map((x) => x.id),
    ...d.languages.map((x) => x.id),
    ...d.certifications.map((x) => x.id),
    ...d.screeningAnswers.map((x) => x.id),
  ];
  return new IdMaker(all);
}

/**
 * Prepare for validation: empty optional fields become undefined (an empty URL
 * is "no URL", not an invalid one) and blank list entries are dropped.
 */
export function clean<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(clean).filter((v) => !(typeof v === "string" && v.trim() === "")) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "string" && v.trim() === "") continue;
      out[k] = clean(v);
    }
    return out as T;
  }
  return typeof value === "string" ? (value.trim() as T) : value;
}

/** "experiences.1.bullets.0.text" → "Experience 2 (Acme) › bullet 1 › text" */
export function describePath(d: Draft, path: string): string {
  const parts = path.split(".");
  const labels: Record<string, [string, (i: number) => string | undefined]> = {
    experiences: ["Experience", (i) => d.experiences[i]?.company],
    projects: ["Project", (i) => d.projects[i]?.name],
    education: ["Education", (i) => d.education[i]?.institution],
    skills: ["Skill", (i) => d.skills[i]?.name],
    languages: ["Language", (i) => d.languages[i]?.name],
    certifications: ["Certification", (i) => d.certifications[i]?.name],
    screeningAnswers: ["Form answer", (i) => d.screeningAnswers[i]?.question],
  };
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const next = Number(parts[i + 1]);
    if (labels[part] && Number.isInteger(next)) {
      const [label, name] = labels[part];
      const n = name(next);
      out.push(`${label} ${next + 1}${n ? ` (${n})` : ""}`);
      i++;
    } else if (part === "bullets" && Number.isInteger(next)) {
      out.push(`bullet ${next + 1}`);
      i++;
    } else {
      out.push(part);
    }
  }
  return out.join(" › ");
}
