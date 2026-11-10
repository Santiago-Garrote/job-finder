import type { JobRequirements } from "./job.ts";
import type { Profile } from "./profile.ts";
import { containsTerm } from "./terms.ts";

export interface RequirementMatch {
  term: string;
  kind: "must" | "nice";
  /** The profile skill that covers it, or "experience" when only mentioned in bullets. */
  coveredBy: string | null;
}

export interface Coverage {
  matches: RequirementMatch[];
  /** 0–100. Must-haves weigh 3×, nice-to-haves 1×; 100 when the job lists nothing. */
  score: number;
}

/** How well the profile covers what the job asks for. Deterministic; no LLM. */
export function requirementCoverage(profile: Profile, req: JobRequirements): Coverage {
  const text = profile.experiences
    .flatMap((e) => e.bullets.map((b) => b.text))
    .concat(profile.projects.flatMap((p) => [p.description, ...p.bullets.map((b) => b.text)]))
    .join("\n");

  const cover = (term: string): string | null => {
    const skill = profile.skills.find((s) =>
      [s.name, ...s.aliases].some((n) => n.toLowerCase() === term.toLowerCase() || containsTerm(term, n) || containsTerm(n, term)),
    );
    if (skill) return skill.name;
    return containsTerm(text, term) ? "experience" : null;
  };

  const matches: RequirementMatch[] = [
    ...req.mustHave.map((term) => ({ term, kind: "must" as const, coveredBy: cover(term) })),
    ...req.niceToHave.map((term) => ({ term, kind: "nice" as const, coveredBy: cover(term) })),
  ];
  const weight = (m: RequirementMatch) => (m.kind === "must" ? 3 : 1);
  const total = matches.reduce((s, m) => s + weight(m), 0);
  const got = matches.filter((m) => m.coveredBy).reduce((s, m) => s + weight(m), 0);
  return { matches, score: total ? Math.round((got / total) * 100) : 100 };
}
