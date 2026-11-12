import { describe, expect, it } from "vitest";
import { mergeGithub, parseGithubLink, readGithub, summarizeManifest, type GithubRead } from "./github.ts";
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
          { repo: "ada/shop", name: "Shop app", description: "AI words", bullets: [{ text: "Built a cart", skills: ["React"] }], skills: ["React", "Stripe"] },
          { repo: "ada/api", name: "Orders API", description: "A REST API", bullets: [{ text: "Built a REST API in Express", skills: ["Express"] }], skills: ["Node.js", "Express"] },
          { repo: "eve/other", name: "Not given", description: "", bullets: [], skills: [] },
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
    expect(m.updated).toEqual(["Shop"]);
    const shop = m.profile.projects.find((x) => x.id === "shop")!;
    expect(shop).toMatchObject({ name: "Shop", description: "My words", url: "https://github.com/ada/shop", skills: ["React", "Stripe"] });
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
    { what: "github.com/nobody/x", reason: "no public repo there" },
    { what: "nope", reason: "not a GitHub link" },
  ]);
});
