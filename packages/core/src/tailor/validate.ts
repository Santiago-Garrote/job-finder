import type { JobRequirements } from "../job.ts";
import { indexBullets, totalYearsOfExperience, type Profile } from "../profile.ts";
import { baseSkillName, containsTerm, extractNumbers } from "../terms.ts";
import type { TailorPlan } from "./plan.ts";

export type IssueKind =
  | "unknown_id"
  | "foreign_bullet"
  | "missing_experience"
  | "new_number"
  | "new_term"
  | "too_long";

export interface ValidationIssue {
  kind: IssueKind;
  /** Where it happened: an id, "summary" or "headline". */
  at: string;
  detail: string;
}

export interface ValidatedPlan {
  plan: TailorPlan;
  issues: ValidationIssue[];
}

/**
 * Enforces the "only real data" rule on an LLM tailoring plan. It never fails:
 * every invalid part is removed or replaced with the original profile content and
 * recorded in `issues`, so the result is always safe to render.
 */
export function validateTailorPlan(
  profile: Profile,
  plan: TailorPlan,
  req: JobRequirements,
  now = new Date(),
): ValidatedPlan {
  const issues: ValidationIssue[] = [];
  const bullets = indexBullets(profile);
  const vocab = buildVocabulary(profile, [...req.mustHave, ...req.niceToHave, ...req.keywords]);

  // Experiences: keep every one, in profile order; only bullets owned by it.
  const planned = new Map(plan.experiences.map((e) => [e.id, e]));
  for (const e of plan.experiences) {
    if (!profile.experiences.some((x) => x.id === e.id)) {
      issues.push({ kind: "unknown_id", at: e.id, detail: "experience not in profile" });
    }
  }
  const experiences = profile.experiences.map((exp) => {
    const p = planned.get(exp.id);
    if (!p) {
      issues.push({ kind: "missing_experience", at: exp.id, detail: "kept all original bullets" });
      return { id: exp.id, bulletIds: exp.bullets.map((b) => b.id) };
    }
    const own = new Set(exp.bullets.map((b) => b.id));
    const bulletIds = dedupe(p.bulletIds).filter((id) => {
      if (own.has(id)) return true;
      issues.push({ kind: bullets.has(id) ? "foreign_bullet" : "unknown_id", at: id, detail: `not a bullet of ${exp.id}` });
      return false;
    });
    return { id: exp.id, bulletIds: bulletIds.length ? bulletIds : exp.bullets.slice(0, 2).map((b) => b.id) };
  });

  const projectIds = keepKnown(plan.projectIds, profile.projects, "project", issues);
  const skillIdsKept = keepKnown(plan.skillIds, profile.skills, "skill", issues);
  const skillIds = skillIdsKept.length ? skillIdsKept : profile.skills.map((s) => s.id);

  // Rewrites: same facts as the source bullet, nothing more.
  const rewrites: TailorPlan["rewrites"] = [];
  for (const r of plan.rewrites) {
    const entry = bullets.get(r.bulletId);
    if (!entry) {
      issues.push({ kind: "unknown_id", at: r.bulletId, detail: "rewrite of unknown bullet" });
      continue;
    }
    const source = entry.bullet.text;
    const allowedSkills = [...entry.bullet.skills, ...entry.ownerSkills];
    const problems = [
      ...newNumbers(r.text, extractNumbers(source)).map((n) => issue("new_number", r.bulletId, n)),
      ...vocab
        .newTerms(r.text, (term) => containsTerm(source, term) || allowedSkills.some((s) => vocab.same(s, term)))
        .map((t) => issue("new_term", r.bulletId, t)),
    ];
    if (r.text.length > Math.max(source.length * 1.5, source.length + 60)) {
      problems.push(issue("too_long", r.bulletId, `${r.text.length} chars vs ${source.length}`));
    }
    if (problems.length) issues.push(...problems);
    else rewrites.push(r);
  }

  // Headline and summary may draw on anything in the profile, but nothing outside it.
  const profileText = allProfileText(profile);
  const own = profileNumbers(profile, now);
  const freeTextOk = (field: "summary" | "headline", text: string) => {
    const problems = freeTextIssues(text, field, { vocab, profileText, own, extra: [] });
    issues.push(...problems);
    return problems.length === 0;
  };
  const summary = freeTextOk("summary", plan.summary) ? plan.summary : profile.basics.summary;
  const headline = freeTextOk("headline", plan.headline) ? plan.headline : profile.basics.headline;

  return { plan: { headline, summary, experiences, projectIds, skillIds, rewrites }, issues };
}

/**
 * What free text written as the candidate (a CV summary, a bid's proposal) claims that the
 * profile can't back: numbers it doesn't contain, and policed terms (the profile's skills
 * plus `terms`, such as what a job asks for) that are neither a listed skill nor written in
 * the profile. `numbers` are other figures it may quote (a price, the client's own), but
 * never as years: "5 years" must come from the profile.
 */
export function unbackedClaims(
  profile: Profile,
  text: string,
  opts: { at: string; terms?: string[]; numbers?: string[]; now?: Date },
): ValidationIssue[] {
  return freeTextIssues(text, opts.at, {
    vocab: buildVocabulary(profile, opts.terms ?? []),
    profileText: allProfileText(profile),
    own: profileNumbers(profile, opts.now ?? new Date()),
    extra: opts.numbers ?? [],
  });
}

/** "5 years", "3+ yrs", "4 años": a number claimed as time (of experience, usually). */
const YEARS = /(\d+(?:[.,]\d+)*)\s*\+?\s*(?:years?|yrs?|años|anos)(?!\p{L})/giu;

function freeTextIssues(
  text: string,
  at: string,
  ctx: { vocab: ReturnType<typeof buildVocabulary>; profileText: string; own: Set<string>; extra: string[] },
): ValidationIssue[] {
  const unbacked = newNumbers(text, [...ctx.own, ...ctx.extra]);
  const years = dedupe([...text.matchAll(YEARS)].flatMap((m) => extractNumbers(m[1]!))).filter((n) => !ctx.own.has(n) && !unbacked.includes(n));
  return [
    ...unbacked.map((n) => issue("new_number", at, n)),
    ...years.map((n) => issue("new_number", at, `${n} years`)),
    ...ctx.vocab
      .newTerms(text, (term) => ctx.vocab.isProfileSkill(term) || containsTerm(ctx.profileText, term))
      .map((t) => issue("new_term", at, t)),
  ];
}

/** Every figure the profile states, its skills' years and the total years of experience. */
function profileNumbers(profile: Profile, now: Date): Set<string> {
  return new Set([
    ...extractNumbers(allProfileText(profile)),
    ...profile.skills.flatMap((s) => (s.years != null ? [String(s.years)] : [])),
    String(totalYearsOfExperience(profile, now)),
  ]);
}

function issue(kind: IssueKind, at: string, detail: string): ValidationIssue {
  return { kind, at, detail };
}

function dedupe<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

function keepKnown(ids: string[], items: { id: string }[], what: string, issues: ValidationIssue[]): string[] {
  const known = new Set(items.map((i) => i.id));
  return dedupe(ids).filter((id) => {
    if (known.has(id)) return true;
    issues.push({ kind: "unknown_id", at: id, detail: `${what} not in profile` });
    return false;
  });
}

function newNumbers(text: string, allowed: string[]): string[] {
  const ok = new Set(allowed);
  return dedupe(extractNumbers(text).filter((n) => !ok.has(n)));
}

/**
 * The terms worth policing: the profile's skills (with aliases) and `jobTerms` (everything
 * the job asks for). A text mentioning one of these must be able to back it up.
 */
function buildVocabulary(profile: Profile, jobTerms: string[]) {
  // Lowercased surface form → canonical key (skill id, or the term itself).
  const canonical = new Map<string, string>();
  for (const s of profile.skills) {
    for (const name of [s.name, baseSkillName(s.name), ...s.aliases]) canonical.set(name.toLowerCase(), `skill:${s.id}`);
  }
  for (const t of jobTerms) if (!canonical.has(t.toLowerCase())) canonical.set(t.toLowerCase(), `term:${t.toLowerCase()}`);

  const surfaces = [...profile.skills.flatMap((s) => [s.name, baseSkillName(s.name), ...s.aliases]), ...jobTerms];
  const key = (t: string) => canonical.get(t.toLowerCase()) ?? `term:${t.toLowerCase()}`;

  return {
    same: (a: string, b: string) => key(a) === key(b),
    isProfileSkill: (t: string) => key(t).startsWith("skill:"),
    /** Vocabulary terms present in `text` that `allowed` rejects, one per canonical key. */
    newTerms(text: string, allowed: (term: string) => boolean): string[] {
      const byKey = new Map<string, string[]>();
      for (const s of surfaces) if (containsTerm(text, s)) byKey.set(key(s), [...(byKey.get(key(s)) ?? []), s]);
      // A canonical term counts as backed if any of its spellings is.
      return [...byKey.values()].filter((spellings) => !spellings.some(allowed)).map((s) => s[0]!);
    },
  };
}

function allProfileText(p: Profile): string {
  return [
    p.basics.headline,
    p.basics.summary,
    ...p.experiences.flatMap((e) => [e.title, e.company, e.start, e.end ?? "", ...e.bullets.map((b) => b.text)]),
    ...p.projects.flatMap((x) => [x.name, x.description, ...x.bullets.map((b) => b.text)]),
    ...p.education.flatMap((e) => [e.degree, e.field ?? "", e.institution]),
    ...p.certifications.map((c) => c.name),
  ].join("\n");
}
