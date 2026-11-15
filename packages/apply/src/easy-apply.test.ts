import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Profile } from "@jf/core";
import type { GenerateObjectRequest, LlmProvider } from "@jf/core/llm";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { answerFields, bestSuggestion, countryCode, matchScreening, pickOption, similarity, stopFor, type FormField } from "./answer.ts";
import { asNumber, easyApply, openJob, splitOptions } from "./easy-apply.ts";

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

const run = (p: Page, llm: LlmProvider, dryRun: boolean, prof = profile, document?: (q: string) => Promise<string | null>) =>
  easyApply(p, {
    url: JOB_URL,
    cvPath,
    dryRun,
    dir,
    log: () => {},
    pace: 0,
    answer: (fields) => answerFields(fields, { profile: prof, llm, job: { title: "Backend Developer", company: "Acme" } }),
    document,
  });

const events = (p: Page) => p.evaluate(() => (window as unknown as { events: string[] }).events);

describe("Easy Apply against a mock of LinkedIn's form", { timeout: 60_000 }, () => {
  it("dry run: fills every step, uploads the CV, stops before submitting and discards", async () => {
    const p = await open(await fixture("easy-apply.html"));
    const r = await run(p, fakeLlm(HONEST), true);
    expect(r.outcome).toEqual({ status: "dry_run" });
    const byQ = Object.fromEntries(r.answers.map((a) => [a.question, `${a.answer} [${a.source}]`]));
    expect(byQ).toMatchObject({
      // LinkedIn's pre-filled values are replaced with the profile's.
      "First name": "Ada [contact]",
      "Email address": "ada@example.com [contact]",
      "Mobile phone number": "+54 11 5555 5555 [contact]",
      // The typeahead's more precise suggestion, not the plain text typed.
      "Location (city)": "Buenos Aires, Argentina [contact]",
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

describe("Easy Apply against the structure of a real LinkedIn step (Sezzle)", { timeout: 60_000 }, () => {
  const SEZZLE = { "work authorization": "Yes", "Bachelor": "Yes" };

  it("finds radio groups LinkedIn renders without visible wrappers, and fills them", async () => {
    const html = (await fixture("easy-apply-linkedin-step.html")).replace(
      '<label for="notice">What is your notice period?</label>',
      '<label for="notice">What is your notice period?</label>',
    );
    const p = await open(html);
    const r = await run(p, fakeLlm({ ...SEZZLE, "notice period": "30 days" }), true);
    expect(r.outcome).toEqual({ status: "dry_run" });
    const ev = await events(p);
    // Country code from the profile phone (+54…), the number without it, replacing LinkedIn's.
    expect(ev).toContain("contact:code=ar,phone=1155555555");
    // No file input on the page: the CV goes in through the upload button's file picker.
    expect(ev).toContain("uploaded:Ada Lovelace - CV.pdf");
    expect(ev).toContain("resume:Ada Lovelace - CV.pdf");
    // Picking "Yes" re-rendered the group (marks gone) and the selection still held.
    expect(ev).toContain("rerendered:bach-y");
    expect(ev).toContain("answers:auth=Yes,bach=Yes,notice=30 days");
    const qs = r.answers.map((a) => a.question);
    expect(qs).toContain("Do you have an eligible work authorization to work in Argentina?");
    expect(qs).toContain("Do you have a Bachelor's in computer science or a related field?");
    // Each question once, even though the step is read more than once.
    expect(new Set(qs).size).toBe(qs.length);
  });

  it("reports questions only LinkedIn's own check requires (\"Este campo es obligatorio\")", async () => {
    const p = await open(await fixture("easy-apply-linkedin-step.html"));
    const r = await run(p, fakeLlm(SEZZLE), true);
    expect(r.outcome.status).toBe("needs_attention");
    expect("questions" in r.outcome && r.outcome.questions).toEqual([{ question: "What is your notice period?", kind: "text", options: [] }]);
    expect(await events(p)).toContain("discard");
  });

  // As in the real form: a bare "Cargar" button, no file input.
  const withTranscripts = async () =>
    (await fixture("easy-apply-linkedin-step.html")).replace(
      "<!--TRANSCRIPTS-->",
      '<div class="group" data-q="transcripts"><p>Please upload a copy of your university transcripts.*</p><p>PDF, DOC, CSV, DOCX, RTF, TXT · 95 MB</p><button type="button" id="transcripts-btn"><span><span>Cargar</span></span></button><div class="err"></div></div>',
    );
  const TRANSCRIPTS = "Please upload a copy of your university transcripts.";

  it("asks for an upload it has no document for, as a file question, and keeps the CV out of it", async () => {
    const p = await open(await withTranscripts());
    const r = await run(p, fakeLlm({ ...SEZZLE, "notice period": "30 days" }), true);
    expect(r.outcome.status).toBe("needs_attention");
    expect("questions" in r.outcome && r.outcome.questions).toEqual([{ question: TRANSCRIPTS, kind: "file", options: [] }]);
    // The CV went in on the resume step only, never into the transcripts upload.
    expect(r.answers.filter((a) => a.source === "cv").map((a) => a.question)).toEqual(["Resume"]);
  });

  it("uploads a document saved for that question through the button's file picker", async () => {
    const transcripts = path.join(dir, "Transcripts.pdf");
    await writeFile(transcripts, "%PDF-1.4 transcripts");
    const p = await open(await withTranscripts());
    const r = await run(p, fakeLlm({ ...SEZZLE, "notice period": "30 days" }), true, profile, async (q) => (q === TRANSCRIPTS ? transcripts : null));
    expect(r.outcome).toEqual({ status: "dry_run" });
    // Once, even though the step is read again after "Revisar".
    expect((await events(p)).filter((e) => e.startsWith("transcripts:"))).toEqual(["transcripts:Transcripts.pdf"]);
    expect(r.answers.find((a) => a.question === TRANSCRIPTS)).toMatchObject({ answer: "Transcripts.pdf", source: "screening" });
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

  it("ticks a lone terms/privacy consent box, in any of its languages, no AI call", async () => {
    const llm = fakeLlm({});
    const box = (key: string, label: string): FormField => ({ key, label, kind: "checkbox", required: false, options: ["Yes", "No"], value: "" });
    const r = await answerFields(
      [
        box("es", "Acepto los términos y condiciones descritos anteriormente"),
        // ABGi (Teamtailor, French).
        box("fr", "Requis. En me connectant, j'accepte d'avoir lu la Politique de confidentialité et de pouvoir recevoir des mises à jour de ABGi"),
        box("pt", "Concordo com os termos de uso e a política de privacidade"),
      ],
      { profile, llm, job: { title: "Dev", company: "Acme" } },
    );
    expect(r.map((x) => x.value)).toEqual(["Yes", "Yes", "Yes"]);
    expect(llm.calls).toBe(0);
  });

  it("a question that can't fit its field is misread, not a question for you", async () => {
    let prompt = "";
    const llm: LlmProvider = {
      name: "fake",
      model: "fake",
      async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>) {
        prompt = req.prompt;
        const object = { answers: [{ key: "a", value: null, basis: "A name can't be Yes or No", misread: true }] };
        return { object: object as z.infer<T>, provider: "fake", model: "fake", usage: {} };
      },
    };
    const field: FormField = {
      key: "a",
      label: "*Applicant Full Name",
      kind: "checkbox",
      required: true,
      options: ["Yes", "No"],
      value: "",
      context: "*Applicant Full Name · *Email · Submit",
    };
    const r = await answerFields([field], { profile, llm, job: { title: "Dev", company: "Acme" } });
    expect(r[0]).toMatchObject({ key: "a", value: null, misread: true });
    // The answerer sees the page text, to check the label against.
    expect(prompt).toContain("*Email · Submit");

    const stop = stopFor([field], r)!;
    expect(stop.questions).toBeUndefined();
    expect(stop.reason).toMatch(/couldn't make sense of "\*Applicant Full Name" \(a checkbox field\).*finish the form on the site/);
  });

  it("stops on real questions and misread fields together, asking you only the real ones", () => {
    const f = (key: string, label: string): FormField => ({ key, label, kind: "text", required: true, options: [], value: "" });
    const stop = stopFor(
      [f("a", "Salary expectations"), f("b", "Garbled"), f("c", "Optional")],
      [
        { key: "a", value: null, reason: "not in the facts" },
        { key: "b", value: null, reason: "?", misread: true },
      ],
    )!;
    expect(stop.questions?.map((q) => q.question)).toEqual(["Salary expectations"]);
    expect(stop.reason).toMatch(/No truthful answer in your profile for: Salary expectations\. It couldn't make sense of "Garbled"/);
    expect(stopFor([f("a", "x")], [{ key: "a", value: "1", source: "ai" }])).toBeNull();
  });

  it("turns a rejected answer into the plain number LinkedIn wants, in the question's unit", () => {
    expect(asNumber("1500 USD", "Expected salary")).toBe("1500");
    expect(asNumber("2.000.000 ARS", "Salary")).toBe("2000000");
    expect(asNumber("1 week", "Notice Period:")).toBe("1");
    expect(asNumber("1 week", "Notice period (in days)")).toBe("7");
    expect(asNumber("2 months", "Notice period in weeks")).toBe("9");
    expect(asNumber("as soon as possible", "Notice period")).toBeNull();
  });

  it("picks the typeahead suggestion that matches, ignoring accents", () => {
    const suggestions = ["Lujan de Cuyo, Mendoza, Argentina", "Luján, Provincia de Buenos Aires, Argentina", "Buenos Aires, Argentina"];
    expect(bestSuggestion(suggestions, "Lujan, Buenos Aires")).toBe("Luján, Provincia de Buenos Aires, Argentina");
    expect(bestSuggestion(suggestions, "Rosario")).toBeNull();
  });

  it("splits a phone into the form's country code option and the rest", () => {
    expect(countryCode(["Chile (+56)", "Argentina (+54)", "Estados Unidos (+1)"], "+5492323584669")).toEqual({ option: "Argentina (+54)", digits: "54" });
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

describe("splitOptions", () => {
  const fluent = "I'm fluent: I can lead meetings, participate in in-depth discussions, and deliver presentations confidently in English";
  it("keeps commas that are part of an option", () => {
    expect(splitOptions(fluent, ["I don't speak English", fluent])).toEqual([fluent]);
  });
  it("still splits several checked options", () => {
    expect(splitOptions(`Node.js, ${fluent}`, ["Node.js", fluent, "Go"])).toEqual(["Node.js", fluent]);
    expect(splitOptions("Node.js, Go", ["Node.js", "Go"])).toEqual(["Node.js", "Go"]);
  });
});
