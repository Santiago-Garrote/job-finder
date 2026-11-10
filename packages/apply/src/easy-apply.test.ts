import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Profile } from "@jf/core";
import type { GenerateObjectRequest, LlmProvider } from "@jf/core/llm";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { answerFields, matchScreening, pickOption, similarity } from "./answer.ts";
import { easyApply, openJob } from "./easy-apply.ts";

const JOB_URL = "https://www.linkedin.com/jobs/view/123/";
const fixture = (name: string) => readFile(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

const profile = Profile.parse({
  basics: { name: "Ada Lovelace", email: "ada@example.com", phone: "+54 11 5555 5555", location: "Buenos Aires" },
  experiences: [
    {
      id: "x",
      company: "X",
      title: "Backend Developer",
      start: "2021-01",
      bullets: [{ id: "x-1", text: "Built Node.js services", skills: ["Node.js"] }],
    },
  ],
  languages: [{ id: "en", name: "English", level: "Professional" }],
  screeningAnswers: [{ id: "auth", question: "Are you legally authorized to work in Argentina?", answer: "Yes" }],
});

/** Answers like a careful model would: from the facts, null for what they don't say. */
function fakeLlm(answers: Record<string, string | null>): LlmProvider & { calls: number } {
  return {
    name: "fake",
    model: "fake",
    calls: 0,
    async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>) {
      this.calls++;
      const fields = JSON.parse(req.prompt.split("Fields to fill (JSON):\n")[1]!) as { key: string; question: string }[];
      const object = {
        answers: fields.map((f) => {
          const hit = Object.entries(answers).find(([q]) => f.question.includes(q));
          return { key: f.key, value: hit ? hit[1] : null, basis: hit ? "from the facts" : "not in the facts" };
        }),
      };
      return { object: object as z.infer<T>, provider: "fake", model: "fake", usage: {} };
    },
  };
}

const HONEST = { "Node.js": "4", "C#": "No", English: "Professional" };

let browser: Browser;
let page: Page;
let dir: string;
let cvPath: string;

beforeAll(async () => {
  browser = await chromium.launch();
  dir = await mkdtemp(path.join(tmpdir(), "jf-apply-test-"));
  cvPath = path.join(dir, "Ada Lovelace - CV.pdf");
  await writeFile(cvPath, "%PDF-1.4 test");
});
afterAll(() => browser?.close());

/** A page logged in to the mock LinkedIn (the session cookie is what the filler checks first). */
async function open(html: string) {
  page = await browser.newPage();
  await page.context().addCookies([{ name: "li_at", value: "test", domain: ".linkedin.com", path: "/", expires: Date.now() / 1000 + 3600 }]);
  await page.route("https://www.linkedin.com/**", (route) => route.fulfill({ contentType: "text/html", body: html }));
  return page;
}

const run = (p: Page, llm: LlmProvider, dryRun: boolean, prof = profile) =>
  easyApply(p, {
    url: JOB_URL,
    cvPath,
    dryRun,
    dir,
    log: () => {},
    pace: 0,
    answer: (fields) => answerFields(fields, { profile: prof, llm, job: { title: "Backend Developer", company: "Acme" } }),
  });

const events = (p: Page) => p.evaluate(() => (window as unknown as { events: string[] }).events);

describe("Easy Apply against a mock of LinkedIn's form", { timeout: 60_000 }, () => {
  it("dry run: fills every step, uploads the CV, stops before submitting and discards", async () => {
    const p = await open(await fixture("easy-apply.html"));
    const r = await run(p, fakeLlm(HONEST), true);
    expect(r.outcome).toEqual({ status: "dry_run" });
    const byQ = Object.fromEntries(r.answers.map((a) => [a.question, `${a.answer} [${a.source}]`]));
    expect(byQ).toMatchObject({
      "First name": "Ada [prefilled]",
      "Email address": "ada@example.com [prefilled]",
      "Mobile phone number": "+54 11 5555 5555 [contact]",
      "Location (city)": "Buenos Aires [contact]",
      "Upload resume": "Ada Lovelace - CV.pdf [cv]",
      "How many years of work experience do you have with Node.js?": "4 [ai]",
      "Do you have experience with C#?": "No [ai]",
      "Are you legally authorized to work in Argentina?": "Yes [screening]",
      "What is your level of proficiency in English?": "Professional [ai]",
    });
    // Optional and unknown: left empty rather than guessed.
    expect(byQ["Expected salary (USD)"]).toBeUndefined();
    const ev = await events(p);
    expect(ev).toContain("city-picked");
    expect(ev).toContain("resume:Ada Lovelace - CV.pdf");
    expect(ev.some((e) => e.startsWith("submit"))).toBe(false);
    expect(ev).toContain("discard");
    expect((await readdir(dir)).some((f) => f.endsWith("-review.png"))).toBe(true);
  });

  it("real run: submits, unfollows the company and sees the confirmation", async () => {
    const p = await open(await fixture("easy-apply.html"));
    const r = await run(p, fakeLlm(HONEST), false);
    expect(r.outcome).toEqual({ status: "submitted" });
    expect(await events(p)).toContain("submit:follow=false");
  });

  it("stops on a required question the profile can't answer, and discards the draft", async () => {
    const p = await open(await fixture("easy-apply.html"));
    const r = await run(p, fakeLlm(HONEST), false, { ...profile, screeningAnswers: [] });
    expect(r.outcome.status).toBe("needs_attention");
    expect("reason" in r.outcome && r.outcome.reason).toContain("legally authorized");
    expect("questions" in r.outcome && r.outcome.questions).toEqual([
      { question: "Are you legally authorized to work in Argentina?", kind: "select", options: ["Yes", "No"] },
    ]);
    const ev = await events(p);
    expect(ev.some((e) => e.startsWith("submit"))).toBe(false);
    expect(ev).toContain("discard");
  });

  it("checks for Easy Apply before anything else, so nothing is tailored for postings without it", async () => {
    const ready = await openJob(await open(await fixture("easy-apply.html")), { url: JOB_URL, dir, log: () => {}, pace: 0 });
    expect(ready.done).toBeNull();
    const external = await openJob(await open("<main><h1>Job</h1><button>Apply</button></main>"), { url: JOB_URL, dir, log: () => {}, pace: 0 });
    expect(external.done?.outcome).toEqual({ status: "external" });
  });

  it("puts the CV only where a CV is asked for, and stops on any other required upload", async () => {
    const html = (await fixture("easy-apply.html")).replace(
      '<label for="salary">',
      '<label for="transcripts">Please upload a copy of your university transcripts.*</label><input type="file" id="transcripts" required /><label for="salary">',
    );
    const p = await open(html);
    const r = await run(p, fakeLlm(HONEST), true);
    expect(r.outcome.status).toBe("needs_attention");
    expect("reason" in r.outcome && r.outcome.reason).toContain("university transcripts");
    expect(await events(p)).toContain("resume:Ada Lovelace - CV.pdf");
    expect(r.answers.filter((a) => a.source === "cv")).toHaveLength(1);
  });

  it("reports postings without Easy Apply as external", async () => {
    const p = await open("<main><h1>Job</h1><button>Apply</button></main>");
    expect((await run(p, fakeLlm({}), true)).outcome).toEqual({ status: "external" });
  });

  it("detects a logged-out session", async () => {
    const p = await browser.newPage();
    expect((await run(p, fakeLlm({}), true)).outcome).toEqual({ status: "logged_out" });
  });
});

describe("answer matching", () => {
  it("matches saved answers to reworded questions", () => {
    const saved = [
      { id: "a", question: "Do you require visa sponsorship?", answer: "No", aliases: [] },
      { id: "b", question: "Expected salary", answer: "3000 USD", aliases: ["salary expectations"] },
    ];
    expect(matchScreening("Will you require visa sponsorship?", saved)?.id).toBe("a");
    expect(matchScreening("What are your salary expectations?", saved)?.id).toBe("b");
    expect(matchScreening("Do you have a driver's license?", saved)).toBeNull();
    expect(similarity("years of experience with React", "How many years of experience do you have with React?")).toBeGreaterThan(0.6);
  });

  it("answers \"how did you hear\" with LinkedIn, no AI call", async () => {
    const llm = fakeLlm({});
    const r = await answerFields(
      [{ key: "a", label: "How did you hear about this opportunity?", kind: "select", required: true, options: ["Referral", "LinkedIn", "Other"], value: "" }],
      { profile, llm, job: { title: "Dev", company: "Acme" } },
    );
    expect(r).toEqual([{ key: "a", value: "LinkedIn", source: "contact" }]);
    expect(llm.calls).toBe(0);
  });

  it("maps answers onto the field's options", () => {
    expect(pickOption(["Yes", "No"], "yes")).toBe("Yes");
    expect(pickOption(["Sí", "No"], "Yes")).toBe("Sí");
    expect(pickOption(["0-1 years", "2-4 years", "5+ years"], "3")).toBe("2-4 years");
    expect(pickOption(["0-1 years", "2-4 years", "5+ years"], "7")).toBe("5+ years");
    expect(pickOption(["Native or bilingual", "Professional"], "Professional")).toBe("Professional");
    expect(pickOption(["Yes", "No"], "maybe")).toBeNull();
  });
});
