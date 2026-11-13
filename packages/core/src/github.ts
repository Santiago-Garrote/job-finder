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
/** Repos read in one go (the AI reads them all at once). */
export const MAX_PICKED_REPOS = 30;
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
  /** With a connected account: what that account did in it. */
  yours?: { login: string; ownsIt: boolean; commits: string[]; pullRequests: string[] };
}

export interface GithubRead {
  repos: GithubRepo[];
  /** Links and repos left out, with why (not found, forks, empty…). */
  skipped: { what: string; reason: string }[];
}

type Fetch = typeof fetch;

export interface GithubOptions {
  fetch?: Fetch;
  /** A connected account's token: private repos it may read, 5,000 reads an hour. */
  token?: string;
  /** The account's login: its own commits and pull requests in each repo are read too. */
  login?: string;
  log?: (line: string) => void;
}

type RepoRow = z.infer<typeof Repo>;

function client(o: GithubOptions) {
  const f = o.fetch ?? fetch;
  const base: Record<string, string> = { "x-github-api-version": "2022-11-28", "user-agent": "job-finder" };
  if (o.token) base.authorization = `Bearer ${o.token}`;
  const request = async (path: string, accept = "application/vnd.github+json", init: RequestInit = {}) => {
    const res = await f(path.startsWith("https://") ? path : `${API}${path}`, { ...init, headers: { ...base, accept, ...(init.headers as Record<string, string>) } });
    if (res.status === 404) return null;
    if (res.status === 401) throw new GithubAuthError("GitHub refused the connection: connect your account again in Settings.");
    if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const at = reset ? ` until ${new Date(reset * 1000).toLocaleTimeString()}` : "";
      throw new Error(
        o.token
          ? `GitHub's hourly limit is used up${at}.`
          : `GitHub's limit for reading without an account is used up${at}. Connect GitHub in Settings to read more.`,
      );
    }
    // 403 without the limit: a repo or file this account (or the app) can't read.
    if (res.status === 403) return null;
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
    return res;
  };
  const api = async (path: string) => (await request(path))?.json() as Promise<unknown> | undefined;
  const graphql = async (query: string, variables: Record<string, unknown> = {}) => {
    const res = await request("/graphql", "application/json", { method: "POST", body: JSON.stringify({ query, variables }) });
    const body = (await res?.json()) as { data?: unknown; errors?: { message: string }[] } | undefined;
    if (!body?.data) throw new Error(`GitHub's GraphQL API: ${body?.errors?.map((e) => e.message).join("; ") ?? "no answer"}`);
    return body.data;
  };
  /** A file's text; with a token through the API (private repos), else from raw.githubusercontent.com (no API limit). */
  const file = async (r: RepoRow, name: string) => {
    if (o.token) return (await request(`/repos/${r.full_name}/contents/${name}?ref=${encodeURIComponent(r.default_branch)}`, "application/vnd.github.raw+json"))?.text() ?? null;
    const res = await f(`${RAW}/${r.full_name}/${r.default_branch}/${name}`, { headers: { "user-agent": "job-finder" } });
    return res.ok ? res.text() : null;
  };
  const readme = async (r: RepoRow) => {
    if (o.token) return (await request(`/repos/${r.full_name}/readme`, "application/vnd.github.raw+json"))?.text() ?? null;
    return (await file(r, "README.md")) ?? (await file(r, "readme.md")) ?? (await file(r, "README"));
  };
  /** Which of MANIFESTS the repo has: with a token, its root listing (one read instead of ten). */
  const manifests = async (r: RepoRow) => {
    if (!o.token) return MANIFESTS;
    const root = z.array(z.object({ name: z.string(), type: z.string() })).safeParse(await api(`/repos/${r.full_name}/contents/?ref=${encodeURIComponent(r.default_branch)}`));
    return root.success ? MANIFESTS.filter((m) => root.data.some((e) => e.type === "file" && e.name === m)) : [];
  };
  return { api, graphql, file, readme, manifests };
}
type Client = ReturnType<typeof client>;

/** The token is no good any more (revoked, expired): the account has to be connected again. */
export class GithubAuthError extends Error {}

/** Public repos from links: a user's or an organisation's (no forks, none empty, the most recently pushed), or single repos. */
export async function readGithub(links: string[], o: GithubOptions = {}): Promise<GithubRead> {
  const c = client(o);
  const log = o.log ?? (() => {});
  const skipped: GithubRead["skipped"] = [];
  const chosen = new Map<string, RepoRow>();
  for (const link of links.map((l) => l.trim()).filter(Boolean)) {
    const t = parseGithubLink(link);
    if (!t) {
      skipped.push({ what: link, reason: "not a GitHub link" });
      continue;
    }
    if (t.kind === "repo") {
      const r = await c.api(`/repos/${t.owner}/${t.repo}`);
      if (!r) skipped.push({ what: link, reason: "no repo there that can be read" });
      else chosen.set(Repo.parse(r).full_name.toLowerCase(), Repo.parse(r));
      continue;
    }
    // /users/<name>/repos lists an organisation's too.
    const list = await c.api(`/users/${t.owner}/repos?per_page=100&sort=pushed&type=owner`);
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
  return { repos: await readAll(c, [...chosen.values()], o), skipped };
}

/** Repos picked by name (owner/name), from the connected account's list. */
export async function readGithubRepos(names: string[], o: GithubOptions = {}): Promise<GithubRead> {
  const c = client(o);
  const skipped: GithubRead["skipped"] = [];
  const rows: RepoRow[] = [];
  for (const name of [...new Set(names.map((n) => n.trim()).filter(Boolean))]) {
    const r = /^[\w.-]+\/[\w.-]+$/.test(name) ? await c.api(`/repos/${name}`) : null;
    if (r) rows.push(Repo.parse(r));
    else skipped.push({ what: name, reason: "no repo there that can be read" });
  }
  return { repos: await readAll(c, rows, o), skipped };
}

const PULL_REQUESTS = `query($after: String) { viewer { pullRequests(first: 100, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
  pageInfo { hasNextPage endCursor } nodes { title bodyText merged repository { nameWithOwner } } } } }`;
const PullRequests = z.object({
  viewer: z.object({
    pullRequests: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
      nodes: z.array(z.object({ title: z.string(), bodyText: z.string(), merged: z.boolean(), repository: z.object({ nameWithOwner: z.string() }) }).nullable()),
    }),
  }),
});

/** The account's own pull requests, by repo (lowercased owner/name): title and the start of the description. */
async function pullRequestsByRepo(c: Client, log: (line: string) => void): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  try {
    let after: string | null = null;
    for (let page = 0; page < 3; page++) {
      const { viewer } = PullRequests.parse(await c.graphql(PULL_REQUESTS, { after }));
      for (const pr of viewer.pullRequests.nodes) {
        if (!pr) continue;
        const key = pr.repository.nameWithOwner.toLowerCase();
        const body = pr.bodyText.replace(/\s+/g, " ").trim().slice(0, 300);
        out.set(key, [...(out.get(key) ?? []), `${pr.title}${pr.merged ? "" : " (not merged)"}${body ? ` — ${body}` : ""}`]);
      }
      if (!viewer.pullRequests.pageInfo.hasNextPage) break;
      after = viewer.pullRequests.pageInfo.endCursor;
    }
  } catch (e) {
    log(`GitHub: couldn't read your pull requests (${e instanceof Error ? e.message : e})`);
  }
  return out;
}

const Commit = z.object({ commit: z.object({ message: z.string() }) });
/** Commits read per repo, newest first. */
const MAX_COMMITS = 100;
/** Of those, the distinct ones the AI reads, each cut to its first line. */
const COMMIT_LINES = 60;

async function readAll(c: Client, rows: RepoRow[], o: GithubOptions): Promise<GithubRepo[]> {
  const log = o.log ?? (() => {});
  const prs = o.login ? await pullRequestsByRepo(c, log) : new Map<string, string[]>();
  return Promise.all(
    rows.map(async (r): Promise<GithubRepo> => {
      const names = await c.manifests(r);
      const [langs, readme, commits, ...files] = await Promise.all([
        c.api(`/repos/${r.full_name}/languages`).catch(() => null),
        c.readme(r).catch(() => null),
        o.login ? c.api(`/repos/${r.full_name}/commits?author=${encodeURIComponent(o.login)}&per_page=${MAX_COMMITS}`).catch(() => null) : null,
        ...names.map((m) => c.file(r, m).catch(() => null)),
      ]);
      const messages = z.array(Commit).safeParse(commits ?? []);
      // First lines are what a commit says it did; merges say nothing.
      const yourCommits = messages.success
        ? [...new Set(messages.data.map((x) => x.commit.message.split("\n")[0]!.trim()).filter((m) => m && !/^Merge (branch|pull request|remote)/i.test(m)).map((m) => m.slice(0, 160)))].slice(0, COMMIT_LINES)
        : [];
      const yourPrs = prs.get(r.full_name.toLowerCase()) ?? [];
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
          names.flatMap((name, i) => {
            const text = files[i];
            return text ? [[name, summarizeManifest(name, text)]] : [];
          }),
        ),
        ...(o.login ? { yours: { login: o.login, ownsIt: r.owner.login.toLowerCase() === o.login.toLowerCase(), commits: yourCommits, pullRequests: yourPrs } } : {}),
      };
    }),
  );
}

/** A repo the connected account can pick from: its own, its organisations', and others' it has contributed to. */
export interface GithubRepoChoice {
  fullName: string;
  description: string;
  private: boolean;
  fork: boolean;
  empty: boolean;
  language: string | null;
  pushed: string | null;
  stars: number;
  /** How it's yours. */
  relation: "owner" | "member" | "contributed";
}

const CONTRIBUTED = `query { viewer { repositoriesContributedTo(first: 100, includeUserRepositories: false,
  contributionTypes: [COMMIT, PULL_REQUEST, REPOSITORY], orderBy: {field: PUSHED_AT, direction: DESC}) {
  nodes { nameWithOwner description isPrivate isFork pushedAt stargazerCount diskUsage primaryLanguage { name } } } } }`;
const Contributed = z.object({
  viewer: z.object({
    repositoriesContributedTo: z.object({
      nodes: z.array(
        z
          .object({
            nameWithOwner: z.string(),
            description: z.string().nullable(),
            isPrivate: z.boolean(),
            isFork: z.boolean(),
            pushedAt: z.string().nullable(),
            stargazerCount: z.number(),
            diskUsage: z.number().nullable(),
            primaryLanguage: z.object({ name: z.string() }).nullable(),
          })
          .nullable(),
      ),
    }),
  }),
});

/** The connected account and every repo it could add: owned, through its organisations, and contributed to. */
export async function listGithubRepos(o: GithubOptions & { token: string }): Promise<{ login: string; repos: GithubRepoChoice[] }> {
  const c = client(o);
  const me = z.object({ login: z.string() }).parse(await c.api("/user"));
  const out = new Map<string, GithubRepoChoice>();
  for (let page = 1; page <= 3; page++) {
    const rows = z.array(Repo.extend({ private: z.boolean() })).parse((await c.api(`/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=100&page=${page}`)) ?? []);
    for (const r of rows) {
      out.set(r.full_name.toLowerCase(), {
        fullName: r.full_name,
        description: r.description ?? "",
        private: r.private,
        fork: r.fork,
        empty: r.size === 0,
        language: r.language ?? null,
        pushed: r.pushed_at ?? null,
        stars: r.stargazers_count ?? 0,
        relation: r.owner.login.toLowerCase() === me.login.toLowerCase() ? "owner" : "member",
      });
    }
    if (rows.length < 100) break;
  }
  try {
    const { viewer } = Contributed.parse(await c.graphql(CONTRIBUTED));
    for (const r of viewer.repositoriesContributedTo.nodes) {
      if (!r || out.has(r.nameWithOwner.toLowerCase())) continue;
      out.set(r.nameWithOwner.toLowerCase(), {
        fullName: r.nameWithOwner,
        description: r.description ?? "",
        private: r.isPrivate,
        fork: r.isFork,
        empty: r.diskUsage === 0,
        language: r.primaryLanguage?.name ?? null,
        pushed: r.pushedAt,
        stars: r.stargazerCount,
        relation: "contributed",
      });
    }
  } catch (e) {
    o.log?.(`GitHub: couldn't list the repos you contributed to (${e instanceof Error ? e.message : e})`);
  }
  return { login: me.login, repos: [...out.values()].sort((a, b) => (b.pushed ?? "").localeCompare(a.pushed ?? "")) };
}

/** An account's token, as GitHub's device sign-in gives it (GitHub App tokens expire unless the app opts out). */
export interface GithubToken {
  accessToken: string;
  /** ISO time; null when it doesn't expire. */
  expiresAt: string | null;
  refreshToken: string | null;
  refreshExpiresAt: string | null;
}

export interface GithubDevice {
  deviceCode: string;
  /** What you type at verificationUri. */
  userCode: string;
  verificationUri: string;
  expiresAt: string;
  /** Seconds between polls. */
  interval: number;
}

const form = async (f: Fetch, url: string, body: Record<string, string>) => {
  const res = await f(url, { method: "POST", headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": "job-finder" }, body: new URLSearchParams(body) });
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (j.error === "device_flow_disabled") throw new Error("The GitHub App doesn't have Device Flow on: tick Enable Device Flow in its settings.");
  if (res.status === 404) throw new Error("GitHub doesn't know that Client ID: check GITHUB_CLIENT_ID against the GitHub App's page.");
  if (!res.ok) throw new Error(`GitHub answered ${res.status} to the sign-in${j.error ? ` (${String(j.error)})` : ""}`);
  return j;
};

const tokenFrom = (j: Record<string, unknown>): GithubToken => {
  const at = (s: unknown) => (typeof s === "number" && s > 0 ? new Date(Date.now() + s * 1000).toISOString() : null);
  return {
    accessToken: String(j.access_token),
    expiresAt: at(j.expires_in),
    refreshToken: typeof j.refresh_token === "string" ? j.refresh_token : null,
    refreshExpiresAt: at(j.refresh_token_expires_in),
  };
};

/** Start GitHub's device sign-in: a code for you to type at github.com/login/device. No callback address needed. */
export async function startGithubDevice(clientId: string, f: Fetch = fetch): Promise<GithubDevice> {
  const j = await form(f, "https://github.com/login/device/code", { client_id: clientId });
  if (typeof j.device_code !== "string") throw new Error(`GitHub didn't start the sign-in: ${String(j.error_description ?? j.error ?? "no code")}`);
  return {
    deviceCode: j.device_code,
    userCode: String(j.user_code),
    verificationUri: String(j.verification_uri),
    expiresAt: new Date(Date.now() + Number(j.expires_in ?? 900) * 1000).toISOString(),
    interval: Number(j.interval ?? 5),
  };
}

export type GithubDevicePoll = { status: "pending" } | { status: "slow_down"; interval: number } | { status: "expired" | "denied" } | { status: "ok"; token: GithubToken };

/** Whether you've entered the code yet: once you have, the token. */
export async function pollGithubDevice(clientId: string, deviceCode: string, f: Fetch = fetch): Promise<GithubDevicePoll> {
  const j = await form(f, "https://github.com/login/oauth/access_token", {
    client_id: clientId,
    device_code: deviceCode,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  });
  if (typeof j.access_token === "string") return { status: "ok", token: tokenFrom(j) };
  switch (j.error) {
    case "authorization_pending":
      return { status: "pending" };
    case "slow_down":
      return { status: "slow_down", interval: Number(j.interval ?? 10) };
    case "expired_token":
      return { status: "expired" };
    case "access_denied":
      return { status: "denied" };
    default:
      throw new Error(`GitHub sign-in: ${String(j.error_description ?? j.error ?? "no token")}`);
  }
}

/** A new token for an expiring one (needs the app's client secret). */
export async function refreshGithubToken(clientId: string, clientSecret: string, refreshToken: string, f: Fetch = fetch): Promise<GithubToken> {
  const j = await form(f, "https://github.com/login/oauth/access_token", {
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  if (typeof j.access_token !== "string") throw new GithubAuthError(`GitHub didn't renew the connection (${String(j.error ?? "no token")}): connect it again in Settings.`);
  return tokenFrom(j);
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
      repos: z.array(z.string()).describe("The repo or repos this project is made of: full names exactly as given, owner/name"),
      existing: z.string().nullable().describe("The exact name of the project already in the profile that this is, or null when it's new"),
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
- One project per piece of software worth a CV entry: real software someone built (an app, a service, a library, a tool, infrastructure as code). Repos that are parts of one system (an organisation's services, its frontend, backend, infrastructure, shared workflows, test kit) are ONE project, with all of them in repos: a CV lists the system once, not each service. Skip, with a reason, repos that are empty templates, config copies, forks of tutorials, or say nothing about what they do. The profile README repo (owner/owner) is never a project, but read it for skills.
- A project that is one already in the profile (listed with its description and bullets; match by what it is, not only the name: a university system may have a different name than its GitHub organisation): set existing to its exact name. Its bullets then hold only what the existing bullets don't already say, and may be empty; its name and description are ignored.
- description: what it is and what it does, one or two sentences. bullets: what was built, each a single concrete fact from the README ("Built a REST API in Spring Boot with JWT auth"), naming the technologies it uses. Write them as the developer's own CV lines, without "I".
- skills on a project and on bullets: only technologies the repo shows (languages, frameworks and libraries from the dependency files, tools the README names). Use their usual names ("React", "Spring Boot", "PostgreSQL", "Docker"), not package names ("react-dom", "spring-boot-starter-web").
- When a repo has <yours> (the developer's own commits and pull requests in it): the bullets describe what the developer did there, from those commits and pull requests, using the README only to say what the project is. In a repo they don't own, never credit them with the whole project: only with what their commits and pull requests show. Group many small commits into a few bullets about the work they add up to ("Built the order service's payment endpoints"), skip trivial ones (typos, formatting, version bumps). A repo where their commits and pull requests are all trivial is skipped, with that reason.
- skills overall: every technology across all repos once, with a category such as "Languages", "Frameworks", "Databases", "Cloud", "Tools".
- description and bullets are CV text: no notes about where a fact came from or what the repo lacks.
- Write in the language of the developer's existing profile (given), whatever language the README is in.`;

export async function githubProjects(llm: LlmProvider, read: GithubRead, profile: Profile): Promise<GithubDraft> {
  const sample = [profile.basics.headline, ...profile.experiences.flatMap((e) => e.bullets.slice(0, 1).map((b) => b.text))].filter(Boolean).slice(0, 3);
  const res = await llm.generateObject({
    task: "import",
    step: "github",
    system: GITHUB_SYSTEM,
    prompt: [
      `The developer's existing profile is written like this: ${JSON.stringify(sample)}`,
      `Projects already in it: ${JSON.stringify(profile.projects.map((p) => ({ name: p.name, url: p.url ?? null, description: p.description, bullets: p.bullets.map((b) => b.text) })))}`,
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
          ...(r.yours
            ? [
                `<yours login="${r.yours.login}" owns_repo="${r.yours.ownsIt}">`,
                `Commits by them (newest first): ${r.yours.commits.length ? `\n- ${r.yours.commits.join("\n- ")}` : "(none)"}`,
                `Pull requests by them: ${r.yours.pullRequests.length ? `\n- ${r.yours.pullRequests.join("\n- ")}` : "(none)"}`,
                "</yours>",
              ]
            : []),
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
  const sameUrl = (a?: string, b?: string) => !!a && !!b && a.replace(/\/$/, "").toLowerCase() === b.replace(/\/$/, "").toLowerCase();
  for (const d of draft.projects) {
    const repos = d.repos.map((r) => byRepo.get(r.toLowerCase())).filter((r) => r !== undefined);
    if (!repos.length) continue; // the AI named repos it wasn't given
    const owners = [...new Set(repos.map((r) => r.fullName.split("/")[0]!))];
    // One repo: its page. Several of one owner: the organisation's. Otherwise the first.
    const url = repos.length === 1 ? repos[0]!.url : owners.length === 1 ? `https://github.com/${owners[0]}` : repos[0]!.url;
    const bullets = (owner: string, existing: string[] = []) => {
      const seen = new Set(existing.map(key));
      return d.bullets
        .map((b) => ({ ...b, text: b.text.trim() }))
        .filter((b) => b.text && !seen.has(key(b.text)) && seen.add(key(b.text)))
        .map((b) => ({ id: ids.child(owner), text: b.text, skills: union([], b.skills) }));
    };
    const i = projects.findIndex(
      (x) =>
        (d.existing && key(x.name) === key(d.existing)) ||
        repos.some((r) => sameUrl(x.url, r.url)) ||
        sameUrl(x.url, url) ||
        key(x.name) === key(d.name) ||
        repos.some((r) => key(x.name) === key(r.fullName.split("/")[1]!)),
    );
    if (i >= 0) {
      const x = projects[i]!;
      // Your text stays; what the repos add goes after it, for you to keep or cut.
      const more = bullets(x.id, x.bullets.map((b) => b.text));
      projects[i] = { ...x, url: x.url ?? url, skills: union(x.skills, d.skills), bullets: [...x.bullets, ...more] };
      updated.push(more.length ? `${x.name} (+${more.length} bullet${more.length === 1 ? "" : "s"})` : x.name);
      continue;
    }
    const id = ids.make(d.name);
    projects.push({ id, name: d.name, url, description: d.description, skills: union([], d.skills), bullets: bullets(id) });
    added.push(d.name);
  }

  // Your GitHub account in your links (not every organisation a repo came from).
  const login = read.repos.find((r) => r.yours)?.yours?.login;
  const accounts = login ? [login] : [...new Set(read.repos.map((r) => r.fullName.split("/")[0]!))];
  const links = [...p.basics.links];
  for (const account of accounts) {
    const href = `https://github.com/${account}`;
    if (!links.some((l) => sameUrl(l.url, href))) links.push({ label: accounts.length > 1 ? `GitHub (${account})` : "GitHub", url: href });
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
