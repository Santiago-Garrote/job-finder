import { describe, expect, it } from "vitest";
import { listGithubRepos, mergeGithub, parseGithubLink, pollGithubDevice, readGithub, readGithubRepos, startGithubDevice, summarizeManifest, type GithubRead } from "./github.ts";
import { Profile } from "./profile.ts";

describe("parseGithubLink", () => {
  it("reads users, organisations and repos, with or without the scheme", () => {
    expect(parseGithubLink("https://github.com/ada")).toEqual({ kind: "owner", owner: "ada" });
    expect(parseGithubLink("github.com/ada/")).toEqual({ kind: "owner", owner: "ada" });
    expect(parseGithubLink("https://www.github.com/ada/tool.git")).toEqual({ kind: "repo", owner: "ada", repo: "tool" });
    expect(parseGithubLink("https://github.com/ada/tool/tree/main/src")).toEqual({ kind: "repo", owner: "ada", repo: "tool" });
    expect(parseGithubLink("ada/tool")).toEqual({ kind: "repo", owner: "ada", repo: "tool" });
  });
  it("isn't fooled by other sites or a bare word", () => {
    expect(parseGithubLink("https://gitlab.com/ada")).toBeNull();
    expect(parseGithubLink("ada")).toBeNull();
  });
});

it("summarizeManifest keeps package.json's dependency names only", () => {
  expect(summarizeManifest("package.json", JSON.stringify({ name: "x", dependencies: { react: "1" }, devDependencies: { vitest: "2" } }))).toBe(
    "dependencies: react, vitest",
  );
  expect(summarizeManifest("go.mod", "module x\n")).toBe("module x\n");
});

const repo = (fullName: string): GithubRead["repos"][number] => ({
  fullName,
  url: `https://github.com/${fullName}`,
  description: "",
  homepage: null,
  topics: [],
  stars: 0,
  languages: ["TypeScript"],
  created: null,
  pushed: null,
  readme: "",
  manifests: {},
});

describe("mergeGithub", () => {
  it("one system's repos become one project, matched to yours by the AI's existing name, with only new bullets added", () => {
    const own = Profile.parse({
      basics: { name: "Ada", email: "ada@example.com" },
      projects: [{ id: "snippets", name: "Snippet Searcher", description: "Mine", bullets: [{ id: "snippets-b1", text: "Built the snippet service" }] }],
    });
    const team: GithubRead = {
      repos: [repo("uni/snippet-service"), repo("uni/ui"), { ...repo("ada/dots"), yours: { login: "ada", ownsIt: true, commits: [], pullRequests: [] } }],
      skipped: [],
    };
    const m = mergeGithub(
      own,
      {
        projects: [
          {
            repos: ["uni/snippet-service", "uni/ui"],
            existing: "Snippet Searcher",
            name: "Ignored",
            description: "Ignored",
            bullets: [
              { text: "Built the snippet service", skills: [] },
              { text: "Added JWT auth to the gateway", skills: ["JWT"] },
            ],
            skills: ["Kotlin"],
          },
        ],
        skipped: [],
        skills: [],
      },
      team,
    );
    expect(m.profile.projects).toHaveLength(1);
    expect(m.profile.projects[0]).toMatchObject({ name: "Snippet Searcher", description: "Mine", url: "https://github.com/uni", skills: ["Kotlin"] });
    expect(m.profile.projects[0]!.bullets.map((b) => b.text)).toEqual(["Built the snippet service", "Added JWT auth to the gateway"]);
    expect(m.updated).toEqual(["Snippet Searcher (+1 bullet)"]);
    // The connected account's link, not each organisation's.
    expect(m.profile.basics.links.map((l) => l.url)).toEqual(["https://github.com/ada"]);
  });

  const p = Profile.parse({
    basics: { name: "Ada", email: "ada@example.com", links: [{ label: "LinkedIn", url: "https://linkedin.com/in/ada" }] },
    projects: [{ id: "shop", name: "Shop", description: "My words", skills: ["React"] }],
    skills: [{ id: "react", name: "React", category: "Frameworks" }],
  });
  const read: GithubRead = { repos: [repo("ada/shop"), repo("ada/api")], skipped: [] };

  it("adds new projects, keeps your text on existing ones, adds skills and the account link", () => {
    const m = mergeGithub(
      p,
      {
        projects: [
          { repos: ["ada/shop"], existing: "Shop", name: "Shop app", description: "AI words", bullets: [{ text: "Built a cart", skills: ["React"] }], skills: ["React", "Stripe"] },
          { repos: ["ada/api"], existing: null, name: "Orders API", description: "A REST API", bullets: [{ text: "Built a REST API in Express", skills: ["Express"] }], skills: ["Node.js", "Express"] },
          { repos: ["eve/other"], existing: null, name: "Not given", description: "", bullets: [], skills: [] },
        ],
        skipped: [],
        skills: [
          { name: "React", category: "Frameworks" },
          { name: "Node.js", category: "Runtimes" },
          { name: "Express", category: "Frameworks" },
          { name: "Stripe", category: null },
        ],
      },
      read,
    );
    expect(m.added).toEqual(["Orders API"]);
    expect(m.updated).toEqual(["Shop (+1 bullet)"]);
    const shop = m.profile.projects.find((x) => x.id === "shop")!;
    expect(shop).toMatchObject({ name: "Shop", description: "My words", url: "https://github.com/ada/shop", skills: ["React", "Stripe"] });
    expect(shop.bullets.map((b) => b.text)).toEqual(["Built a cart"]);
    const api = m.profile.projects.find((x) => x.name === "Orders API")!;
    expect(api.bullets).toEqual([{ id: `${api.id}-b1`, text: "Built a REST API in Express", skills: ["Express"] }]);
    expect(m.skills.sort()).toEqual(["Express", "Node.js", "Stripe"]);
    expect(m.profile.skills.find((s) => s.name === "Node.js")?.category).toBe("Runtimes");
    expect(m.profile.basics.links.map((l) => l.url)).toEqual(["https://linkedin.com/in/ada", "https://github.com/ada"]);
    expect(Profile.safeParse(m.profile).success).toBe(true);
  });
});

it("readGithub: a user's repos without forks or empty ones, a single repo, and its README and dependencies", async () => {
  const r = (full: string, o: Record<string, unknown> = {}) => ({
    name: full.split("/")[1],
    full_name: full,
    html_url: `https://github.com/${full}`,
    fork: false,
    size: 10,
    default_branch: "main",
    owner: { login: full.split("/")[0] },
    ...o,
  });
  const routes: Record<string, unknown> = {
    "https://api.github.com/users/ada/repos?per_page=100&sort=pushed&type=owner": [r("ada/app"), r("ada/fork", { fork: true }), r("ada/empty", { size: 0 })],
    "https://api.github.com/repos/uni/thesis": r("uni/thesis"),
    "https://api.github.com/repos/ada/app/languages": { TypeScript: 900, CSS: 100 },
    "https://api.github.com/repos/uni/thesis/languages": { Java: 10 },
    "https://raw.githubusercontent.com/ada/app/main/README.md": "# App\nA todo app",
    "https://raw.githubusercontent.com/ada/app/main/package.json": JSON.stringify({ dependencies: { next: "16" } }),
  };
  const fakeFetch = (async (url: string) => {
    const body = routes[url];
    if (body === undefined) return new Response("", { status: 404 });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const got = await readGithub(["https://github.com/ada", "github.com/uni/thesis", "github.com/nobody/x", "nope"], { fetch: fakeFetch });
  expect(got.repos.map((x) => x.fullName)).toEqual(["ada/app", "uni/thesis"]);
  expect(got.repos[0]).toMatchObject({ languages: ["TypeScript", "CSS"], readme: "# App\nA todo app", manifests: { "package.json": "dependencies: next" } });
  expect(got.skipped).toEqual([
    { what: "ada/fork", reason: "a fork" },
    { what: "ada/empty", reason: "empty" },
    { what: "github.com/nobody/x", reason: "no repo there that can be read" },
    { what: "nope", reason: "not a GitHub link" },
  ]);
});

/** A fetch that answers from a table: "METHOD url" or just the url; anything else is a 404. */
function fakeFetch(routes: Record<string, unknown>, seen: { url: string; init?: RequestInit }[] = []) {
  return (async (url: string, init?: RequestInit) => {
    seen.push({ url, init });
    const body = routes[`${init?.method ?? "GET"} ${url}`] ?? routes[url];
    if (body === undefined) return new Response("", { status: 404 });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
}

describe("device sign-in", () => {
  it("gives a code, then waits until you've typed it, then the token", async () => {
    const f = fakeFetch({ "POST https://github.com/login/device/code": { device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 } });
    expect(await startGithubDevice("Iv1.x", f)).toMatchObject({ deviceCode: "dc", userCode: "ABCD-1234", interval: 5 });
    const answer = (body: unknown) => fakeFetch({ "POST https://github.com/login/oauth/access_token": body });
    expect(await pollGithubDevice("Iv1.x", "dc", answer({ error: "authorization_pending" }))).toEqual({ status: "pending" });
    expect(await pollGithubDevice("Iv1.x", "dc", answer({ error: "slow_down", interval: 10 }))).toEqual({ status: "slow_down", interval: 10 });
    expect(await pollGithubDevice("Iv1.x", "dc", answer({ error: "access_denied" }))).toEqual({ status: "denied" });
    const ok = await pollGithubDevice("Iv1.x", "dc", answer({ access_token: "ghu_1", expires_in: 28800, refresh_token: "ghr_1", refresh_token_expires_in: 15897600 }));
    expect(ok).toMatchObject({ status: "ok", token: { accessToken: "ghu_1", refreshToken: "ghr_1" } });
    const lasting = await pollGithubDevice("Iv1.x", "dc", answer({ access_token: "ghu_2" }));
    expect(lasting).toMatchObject({ token: { accessToken: "ghu_2", expiresAt: null, refreshToken: null } });
  });
});

const row = (full: string, o: Record<string, unknown> = {}) => ({
  name: full.split("/")[1],
  full_name: full,
  html_url: `https://github.com/${full}`,
  fork: false,
  private: false,
  size: 10,
  default_branch: "main",
  owner: { login: full.split("/")[0] },
  pushed_at: "2026-01-01T00:00:00Z",
  ...o,
});

it("listGithubRepos: yours, your organisations' and those you contributed to, newest first", async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  const f = fakeFetch(
    {
      "https://api.github.com/user": { login: "ada" },
      "https://api.github.com/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=100&page=1": [
        row("ada/app", { private: true, pushed_at: "2026-03-01T00:00:00Z" }),
        row("uni/team", { pushed_at: "2026-02-01T00:00:00Z" }),
      ],
      "POST https://api.github.com/graphql": {
        data: {
          viewer: {
            repositoriesContributedTo: {
              nodes: [
                { nameWithOwner: "uni/team", description: null, isPrivate: false, isFork: false, pushedAt: "2026-02-01T00:00:00Z", stargazerCount: 0, diskUsage: 5, primaryLanguage: null },
                { nameWithOwner: "big/lib", description: "A lib", isPrivate: false, isFork: false, pushedAt: "2026-04-01T00:00:00Z", stargazerCount: 900, diskUsage: 5, primaryLanguage: { name: "Go" } },
              ],
            },
          },
        },
      },
    },
    seen,
  );
  const got = await listGithubRepos({ token: "ghu_1", fetch: f });
  expect(got.login).toBe("ada");
  expect(got.repos.map((r) => [r.fullName, r.relation, r.private])).toEqual([
    ["big/lib", "contributed", false],
    ["ada/app", "owner", true],
    ["uni/team", "member", false],
  ]);
  expect((seen[0]!.init?.headers as Record<string, string>).authorization).toBe("Bearer ghu_1");
});

it("readGithubRepos with an account: through the API, with your own commits and pull requests", async () => {
  const f = fakeFetch({
    "https://api.github.com/repos/uni/team": row("uni/team"),
    "https://api.github.com/repos/uni/team/contents/?ref=main": [{ name: "pom.xml", type: "file" }, { name: "src", type: "dir" }],
    "https://api.github.com/repos/uni/team/contents/pom.xml?ref=main": "<project>spring-boot</project>",
    "https://api.github.com/repos/uni/team/readme": "# Team project",
    "https://api.github.com/repos/uni/team/languages": { Java: 10 },
    "https://api.github.com/repos/uni/team/commits?author=ada&per_page=100": [
      { commit: { message: "Add JWT auth to the gateway\n\nlong body" } },
      { commit: { message: "Merge branch 'main' into feat" } },
      { commit: { message: "Add JWT auth to the gateway" } },
    ],
    "POST https://api.github.com/graphql": {
      data: { viewer: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ title: "Payments endpoint", bodyText: "Adds POST /pay", merged: true, repository: { nameWithOwner: "uni/team" } }] } } },
    },
  });
  const got = await readGithubRepos(["uni/team", "not a repo"], { token: "ghu_1", login: "ada", fetch: f });
  expect(got.repos[0]).toMatchObject({
    readme: "# Team project",
    manifests: { "pom.xml": "<project>spring-boot</project>" },
    yours: { login: "ada", ownsIt: false, commits: ["Add JWT auth to the gateway"], pullRequests: ["Payments endpoint — Adds POST /pay"] },
  });
  expect(got.skipped).toEqual([{ what: "not a repo", reason: "no repo there that can be read" }]);
});
