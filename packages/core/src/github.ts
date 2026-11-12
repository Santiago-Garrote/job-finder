import { z } from "zod";
import { IdMaker } from "./ids.ts";
import type { LlmProvider } from "./llm/types.ts";
import { addSkills, allIds, withReferencedSkills, type Profile, type Project } from "./profile.ts";

/**
 * Projects and skills from GitHub: public repos of a user or an organisation, or single
 * repos, read without an account (GitHub allows 60 API calls an hour that way; set
 * GITHUB_TOKEN for more). The AI turns each repo's README, languages and dependency files
 * into a project with what it shows; `mergeGithub` adds them to the profile for you to
 * review. Nothing is saved here.
 */
const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
/** Repos read per user or organisation link: the most recently pushed. */
const MAX_REPOS = 15;
const README_CHARS = 5000;
/** Files that say what a repo is built with, tried as raw files (they don't count against the API limit). */
const MANIFESTS = ["package.json", "pom.xml", "build.gradle.kts", "build.gradle", "requirements.txt", "pyproject.toml", "go.mod", "Cargo.toml", "composer.json", "Gemfile"];

export type GithubTarget = { kind: "owner"; owner: string } | { kind: "repo"; owner: string; repo: string };

/** "github.com/ada", "https://github.com/ada/tool/tree/main", "ada/tool" → what to read; null when it isn't GitHub. */
export function parseGithubLink(raw: string): GithubTarget | null {
  const s = raw.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  const m = s.match(/^(?:github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?:\/([A-Za-z0-9._-]+))?(?:[/?#].*)?$/);
  if (!m || (!/^github\.com\//i.test(s) && !m[2])) return null;
  const repo = m[2]?.replace(/\.git$/, "");
  return repo ? { kind: "repo", owner: m[1]!, repo } : { kind: "owner", owner: m[1]! };
}

const Repo = z.object({
  name: z.string(),
  full_name: z.string(),
  html_url: z.string(),
  description: z.string().nullish(),
  homepage: z.string().nullish(),
  fork: z.boolean(),
  archived: z.boolean().nullish(),
  size: z.number(),
  language: z.string().nullish(),
  topics: z.array(z.string()).nullish(),
  stargazers_count: z.number().nullish(),
  default_branch: z.string(),
  pushed_at: z.string().nullish(),
  created_at: z.string().nullish(),
  owner: z.object({ login: z.string() }),
});

/** One repo as the AI reads it. */
export interface GithubRepo {
  fullName: string;
  url: string;
  description: string;
  homepage: string | null;
  topics: string[];
  stars: number;
  /** Bytes of code per language, largest first. */
  languages: string[];
  created: string | null;
  pushed: string | null;
  readme: string;
  /** File name → what it lists (dependency names, or the start of the file). */
  manifests: Record<string, string>;
}

export interface GithubRead {
  repos: GithubRepo[];
  /** Links and repos left out, with why (not found, forks, empty…). */
  skipped: { what: string; reason: string }[];
}

type Fetch = typeof fetch;

export async function readGithub(links: string[], o: { fetch?: Fetch; token?: string; log?: (line: string) => void } = {}): Promise<GithubRead> {
  const f = o.fetch ?? fetch;
  const log = o.log ?? (() => {});
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "job-finder" };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const api = async (path: string) => {
    const res = await f(`${API}${path}`, { headers });
    if (res.status === 404) return null;
    if (res.status === 403 || res.status === 429) {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const at = reset ? ` until ${new Date(reset * 1000).toLocaleTimeString()}` : "";
      throw new Error(`GitHub's limit for reading without an account is used up${at}. Set GITHUB_TOKEN (any token, no scopes) to read more.`);
    }
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
    return res.json() as Promise<unknown>;
  };
  const raw = async (repo: z.infer<typeof Repo>, file: string) => {
    const res = await f(`${RAW}/${repo.full_name}/${repo.default_branch}/${file}`, { headers: { "user-agent": "job-finder" } });
    return res.ok ? res.text() : null;
  };

  const skipped: GithubRead["skipped"] = [];
  const chosen = new Map<string, z.infer<typeof Repo>>();
  for (const link of links.map((l) => l.trim()).filter(Boolean)) {
    const t = parseGithubLink(link);
    if (!t) {
      skipped.push({ what: link, reason: "not a GitHub link" });
      continue;
    }
    if (t.kind === "repo") {
      const r = await api(`/repos/${t.owner}/${t.repo}`);
      if (!r) skipped.push({ what: link, reason: "no public repo there" });
      else chosen.set(Repo.parse(r).full_name.toLowerCase(), Repo.parse(r));
      continue;
    }
    // /users/<name>/repos lists an organisation's too.
    const list = await api(`/users/${t.owner}/repos?per_page=100&sort=pushed&type=owner`);
    if (!list) {
      skipped.push({ what: link, reason: "no GitHub user or organisation by that name" });
      continue;
    }
    const repos = z.array(Repo).parse(list);
    let taken = 0;
    for (const r of repos) {
      // The profile README repo (ada/ada) is about the person, not a project; it's still read for skills.
      const why = r.fork ? "a fork" : r.size === 0 ? "empty" : taken >= MAX_REPOS ? `only the ${MAX_REPOS} most recently pushed are read` : null;
      if (why) {
        skipped.push({ what: r.full_name, reason: why });
        continue;
      }
      chosen.set(r.full_name.toLowerCase(), r);
      taken++;
    }
    log(`GitHub: ${t.owner} has ${repos.length} public repos; reading ${taken}`);
  }

  const repos = await Promise.all(
    [...chosen.values()].map(async (r): Promise<GithubRepo> => {
      const [langs, readme, ...manifests] = await Promise.all([
        api(`/repos/${r.full_name}/languages`).catch(() => null),
        raw(r, "README.md").then((t) => t ?? raw(r, "readme.md")).then((t) => t ?? raw(r, "README")),
        ...MANIFESTS.map((m) => raw(r, m)),
      ]);
      return {
        fullName: r.full_name,
        url: r.html_url,
        description: r.description ?? "",
        homepage: r.homepage || null,
        topics: r.topics ?? [],
        stars: r.stargazers_count ?? 0,
        languages: Object.entries((langs ?? {}) as Record<string, number>)
          .sort((a, b) => b[1] - a[1])
          .map(([l]) => l),
        created: r.created_at?.slice(0, 7) ?? null,
        pushed: r.pushed_at?.slice(0, 7) ?? null,
        readme: (readme ?? "").slice(0, README_CHARS),
        manifests: Object.fromEntries(
          MANIFESTS.flatMap((name, i) => {
            const text = manifests[i];
            return text ? [[name, summarizeManifest(name, text)]] : [];
          }),
        ),
      };
    }),
  );
  return { repos, skipped };
}

/** A dependency file, short: package.json's dependency names, the start of anything else. */
export function summarizeManifest(name: string, text: string): string {
  if (name === "package.json" || name === "composer.json") {
    try {
      const j = JSON.parse(text) as Record<string, unknown>;
      const keys = (k: string) => Object.keys((j[k] as Record<string, unknown> | undefined) ?? {});
      const deps = name === "package.json" ? [...keys("dependencies"), ...keys("devDependencies")] : [...keys("require"), ...keys("require-dev")];
      return `dependencies: ${deps.join(", ") || "(none)"}`;
    } catch {
      return text.slice(0, 1500);
    }
  }
  return text.slice(0, 1500);
}

const AiBullet = z.object({ text: z.string(), skills: z.array(z.string()) });
export const GithubDraft = z.object({
  projects: z.array(
    z.object({
      repo: z.string().describe("The repo's full name exactly as given, owner/name"),
      name: z.string().describe("A readable project name"),
      description: z.string().describe("One or two sentences: what it is and does"),
      bullets: z.array(AiBullet).describe("What was built, one fact per bullet; empty when the repo says too little"),
      skills: z.array(z.string()).describe("Technologies the repo shows"),
    }),
  ),
  skipped: z.array(z.object({ repo: z.string(), reason: z.string() })).describe("Repos that aren't worth a CV entry, and why"),
  skills: z.array(z.object({ name: z.string(), category: z.string().nullable() })).describe("Every technology shown across the repos, once"),
});
export type GithubDraft = z.infer<typeof GithubDraft>;

const GITHUB_SYSTEM = `You turn a developer's GitHub repositories into CV projects and skills.
Use only what each repo shows: its description, README, languages, topics and dependency files. Don't invent features, users, numbers or results; if the README is thin, keep the description short and the bullets few or none.
- One project per repo worth a CV entry: real software someone built (an app, a service, a library, a tool, infrastructure as code). Skip, with a reason, repos that are empty templates, config copies, forks of tutorials, or say nothing about what they do. The profile README repo (owner/owner) is never a project, but read it for skills.
- description: what it is and what it does, one or two sentences. bullets: what was built, each a single concrete fact from the README ("Built a REST API in Spring Boot with JWT auth"), naming the technologies it uses. Write them as the developer's own CV lines, without "I".
- skills on a project and on bullets: only technologies the repo shows (languages, frameworks and libraries from the dependency files, tools the README names). Use their usual names ("React", "Spring Boot", "PostgreSQL", "Docker"), not package names ("react-dom", "spring-boot-starter-web").
- skills overall: every technology across all repos once, with a category such as "Languages", "Frameworks", "Databases", "Cloud", "Tools".
- description and bullets are CV text: no notes about where a fact came from or what the repo lacks.
- Write in the language of the developer's existing profile (given), whatever language the README is in.`;

export async function githubProjects(llm: LlmProvider, read: GithubRead, profile: Profile): Promise<GithubDraft> {
  const sample = [profile.basics.headline, ...profile.experiences.flatMap((e) => e.bullets.slice(0, 1).map((b) => b.text))].filter(Boolean).slice(0, 3);
  const res = await llm.generateObject({
    task: "import",
    system: GITHUB_SYSTEM,
    prompt: [
      `The developer's existing profile is written like this: ${JSON.stringify(sample)}`,
      `Projects already in it (don't rename these; describe the repo anyway): ${JSON.stringify(profile.projects.map((p) => p.name))}`,
      "",
      ...read.repos.map((r) =>
        [
          `<repo name="${r.fullName}">`,
          `Description: ${r.description || "(none)"}`,
          r.homepage ? `Homepage: ${r.homepage}` : "",
          r.topics.length ? `Topics: ${r.topics.join(", ")}` : "",
          `Languages: ${r.languages.join(", ") || "(none)"}`,
          `Created ${r.created ?? "?"}, last pushed ${r.pushed ?? "?"}, ${r.stars} stars`,
          ...Object.entries(r.manifests).map(([f, t]) => `<file name="${f}">\n${t}\n</file>`),
          `<readme>\n${r.readme || "(none)"}\n</readme>`,
          "</repo>",
        ]
          .filter(Boolean)
          .join("\n"),
      ),
    ].join("\n"),
    schema: GithubDraft,
    schemaName: "github_projects",
    maxTokens: 8000,
  });
  return res.object;
}

export interface GithubMerge {
  profile: Profile;
  added: string[];
  /** Projects already in the profile: given the repo's link and its skills, their text kept. */
  updated: string[];
  skills: string[];
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * The AI's projects and skills added to the profile. A project that's already there (same
 * repo link, or the same name) keeps your text and gains the link and the skills; new ones
 * are added; the GitHub account goes in your links. Pure.
 */
export function mergeGithub(p: Profile, draft: GithubDraft, read: GithubRead): GithubMerge {
  const ids = new IdMaker(allIds(p));
  const byRepo = new Map(read.repos.map((r) => [r.fullName.toLowerCase(), r]));
  const projects = [...p.projects];
  const added: string[] = [];
  const updated: string[] = [];
  for (const d of draft.projects) {
    const repo = byRepo.get(d.repo.toLowerCase());
    if (!repo) continue; // the AI named a repo it wasn't given
    const i = projects.findIndex((x) => (x.url && x.url.replace(/\/$/, "").toLowerCase() === repo.url.toLowerCase()) || key(x.name) === key(d.name) || key(x.name) === key(repo.fullName.split("/")[1]!));
    if (i >= 0) {
      const x = projects[i]!;
      projects[i] = { ...x, url: x.url ?? repo.url, skills: union(x.skills, d.skills) };
      updated.push(x.name);
      continue;
    }
    const id = ids.make(d.name);
    const project: Project = {
      id,
      name: d.name,
      url: repo.url,
      description: d.description,
      skills: union([], d.skills),
      bullets: d.bullets.filter((b) => b.text.trim()).map((b) => ({ id: ids.child(id), text: b.text.trim(), skills: union([], b.skills) })),
    };
    projects.push(project);
    added.push(d.name);
  }

  const links = [...p.basics.links];
  const owners = [...new Set(read.repos.map((r) => r.fullName.split("/")[0]!))];
  for (const owner of owners) {
    const url = `https://github.com/${owner}`;
    if (!links.some((l) => l.url.replace(/\/$/, "").toLowerCase() === url.toLowerCase())) links.push({ label: owners.length > 1 ? `GitHub (${owner})` : "GitHub", url });
  }

  const before = new Set(p.skills.map((s) => s.name.toLowerCase()));
  const withSkills = addSkills({ ...p, basics: { ...p.basics, links }, projects }, draft.skills.map((s) => s.name));
  // Categories for the new ones, as the AI gave them.
  const category = new Map(draft.skills.map((s) => [s.name.toLowerCase(), s.category]));
  const next = withReferencedSkills({
    ...withSkills.profile,
    skills: withSkills.profile.skills.map((s) => (before.has(s.name.toLowerCase()) || s.category ? s : { ...s, category: category.get(s.name.toLowerCase()) ?? undefined })),
  });
  return { profile: next, added, updated, skills: next.skills.filter((s) => !before.has(s.name.toLowerCase())).map((s) => s.name) };
}

const union = (a: string[], b: string[]) => {
  const seen = new Set(a.map((s) => s.toLowerCase()));
  return [...a, ...b.map((s) => s.trim()).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()))];
};
