import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Profile } from "@jf/core";
import type { GenerateObjectRequest, LlmProvider } from "@jf/core/llm";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { answerFields } from "./answer.ts";
import { openCompanySite, resolveCompanySite } from "./company.ts";
import { installHelpers } from "./easy-apply.ts";
import { memoryRuleStore, type RuleStore } from "./rules.ts";
import { closedPosting, detectSystem, hiringHost, jobIdOf, sameSite } from "./systems.ts";

const fixture = (name: string) => readFile(new URL(`../fixtures/sites/${name}`, import.meta.url), "utf8");

const profile = Profile.parse({
  basics: { name: "Ada Lovelace", email: "ada@example.com", phone: "+54 11 5555 5555", location: "Buenos Aires" },
  experiences: [{ id: "x", company: "X", title: "Backend Developer", start: "2021-01", bullets: [{ id: "x-1", text: "Built Node.js services", skills: ["Node.js"] }] }],
  screeningAnswers: [{ id: "auth", question: "Are you legally authorized to work in Argentina?", answer: "Yes" }],
});

type Navigate = (snapshot: string) => { action: "fill" | "click" | "submit" | "stop"; ref: string | null; reason: string };

/** Answers form questions by substring, and navigates with a script; counts both kinds of calls. */
function fakeLlm(answers: Record<string, string | null>, navigate?: Navigate) {
  const calls = { answer: 0, navigate: 0 };
  const llm: LlmProvider = {
    name: "fake",
    model: "fake",
    async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>) {
      let object: unknown;
      if (req.schemaName === "navigation_step") {
        calls.navigate++;
        if (!navigate) throw new Error("no navigation expected");
        object = navigate(req.prompt);
      } else {
        calls.answer++;
        const fields = JSON.parse(req.prompt.split("Fields to fill (JSON):\n")[1]!) as { key: string; question: string }[];
        object = {
          answers: fields.map((f) => {
            const hit = Object.entries(answers).find(([q]) => f.question.includes(q));
            return { key: f.key, value: hit ? hit[1] : null, basis: hit ? "from the facts" : "not in the facts" };
          }),
        };
      }
      return { object: object as z.infer<T>, provider: "fake", model: "fake", usage: {} };
    },
  };
  return { llm, calls };
}

let browser: Browser;
let dir: string;
let cvPath: string;
beforeAll(async () => {
  browser = await chromium.launch();
  dir = await mkdtemp(path.join(tmpdir(), "jf-company-test-"));
  cvPath = path.join(dir, "Ada Lovelace - CV.pdf");
  await writeFile(cvPath, "%PDF-1.4 test");
});
afterAll(() => browser?.close());

/** A browser that can reach only these local pages (everything else is blocked). */
async function sites(routes: Record<string, string>): Promise<Page> {
  const context = await browser.newContext();
  await context.route("**/*", (route) => route.abort());
  for (const [url, body] of Object.entries(routes)) {
    await context.route(url, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body }));
  }
  await installHelpers(context);
  return context.newPage();
}

const events = (p: Page) => p.evaluate(() => (window as unknown as { events?: string[] }).events ?? []);

async function apply(page: Page, url: string, opts: { dryRun: boolean; llm: LlmProvider; store?: RuleStore; code?: (since: Date) => Promise<string | null>; seePage?: boolean }) {
  const opened = await openCompanySite(page, { url, dir, log: () => {}, store: opts.store ?? memoryRuleStore(), pace: 0 });
  if (opened.done) return { system: opened.system, ...opened.done };
  const r = await opened.fill({
    cvPath,
    dryRun: opts.dryRun,
    llm: opts.llm,
    answer: (fields) => answerFields(fields, { profile, llm: opts.llm, job: { title: "Backend Developer", company: "Acme" } }),
    code: opts.code,
    seePage: opts.seePage,
  });
  return { system: opened.system, ...r };
}

const GREENHOUSE = "https://boards.greenhouse.io/acme/jobs/123";
const CUSTOM = "https://careers.acme-corp.com/jobs/42";
const ODDBALL = "https://jobs.oddball.io/role/7";

describe("company sites", { timeout: 60_000 }, () => {
  it("follows LinkedIn's Apply button through externalApply to the company's page", async () => {
    const page = await sites({
      "https://www.linkedin.com/jobs/view/1/": await fixture("linkedin-offsite.html"),
      "https://www.linkedin.com/jobs/view/externalApply/**": await fixture("external-apply-redirect.html"),
      [GREENHOUSE]: await fixture("greenhouse.html"),
    });
    await page.goto("https://www.linkedin.com/jobs/view/1/");
    const site = await resolveCompanySite(page, () => {});
    expect(site?.url).toBe(GREENHOUSE);
    expect(detectSystem(site!.url)).toBe("greenhouse");
  });

  it("Greenhouse: the built-in rule fills the one-page form, no navigation AI; dry run stops before submit", async () => {
    const page = await sites({ [GREENHOUSE]: await fixture("greenhouse.html") });
    const { llm, calls } = fakeLlm({});
    const r = await apply(page, GREENHOUSE, { dryRun: true, llm });
    expect(r.system).toBe("greenhouse");
    expect(r.outcome).toEqual({ status: "dry_run" });
    expect(calls.navigate).toBe(0);
    const byQ = Object.fromEntries(r.answers.map((a) => [a.question, `${a.answer} [${a.source}]`]));
    expect(byQ).toMatchObject({
      "First Name": "Ada [contact]",
      Email: "ada@example.com [contact]",
      "Resume/CV": "Ada Lovelace - CV.pdf [cv]",
      "Are you legally authorized to work in Argentina?": "Yes [screening]",
    });
    expect((await events(page)).some((e) => e.startsWith("submitted"))).toBe(false);
  });

  it("Greenhouse: a real run submits and sees the confirmation", async () => {
    const page = await sites({ [GREENHOUSE]: await fixture("greenhouse.html") });
    const r = await apply(page, GREENHOUSE, { dryRun: false, llm: fakeLlm({}).llm });
    expect(r.outcome).toEqual({ status: "submitted" });
    expect(await events(page)).toContain("submitted:Ada,ada@example.com,Ada Lovelace - CV.pdf,Yes");
  });

  it("a company's own two-step site in Spanish goes through the generic flow without AI navigation", async () => {
    const page = await sites({ [CUSTOM]: await fixture("custom-two-step.html") });
    const { llm, calls } = fakeLlm({ "autorización para trabajar": "Sí", "experiencia con Node.js": "4" });
    const r = await apply(page, CUSTOM, { dryRun: false, llm });
    expect(r.outcome).toEqual({ status: "submitted" });
    expect(calls.navigate).toBe(0);
    const ev = await events(page);
    expect(ev).toContain("cookies");
    expect(ev).toContain("submitted:Ada,Ada Lovelace - CV.pdf,Sí,4");
  });

  it("the same two-step site: a dry run stops at 'Enviar postulación' without sending", async () => {
    const page = await sites({ [CUSTOM]: await fixture("custom-two-step.html") });
    const r = await apply(page, CUSTOM, { dryRun: true, llm: fakeLlm({ "autorización para trabajar": "Sí", "experiencia con Node.js": "4" }).llm });
    expect(r.outcome).toEqual({ status: "dry_run" });
    expect(r.answers.find((a) => a.question === "Currículum (CV)")).toMatchObject({ answer: "Ada Lovelace - CV.pdf", source: "cv" });
  });

  it("a dry run stops where 'Continuar' would save your details, and sends nothing", async () => {
    const url = "https://applicants.mendelish.com/jobs/1";
    const page = await sites({ [url]: await fixture("save-first-step.html") });
    const saved: string[] = [];
    await page.context().route("**/api/candidates", (route) => (saved.push(route.request().method()), route.fulfill({ body: "{}" })));
    const r = await apply(page, url, { dryRun: true, llm: fakeLlm({}).llm });
    expect(r.outcome).toEqual({ status: "dry_run" });
    expect(saved).toEqual([]);
    expect(r.answers.find((a) => a.question.startsWith("Acepto los términos"))).toMatchObject({ answer: "Yes" });
  });

  it("the same site, for real: saves the first step, waits, then fills and sends the next", async () => {
    const url = "https://applicants.mendelish.com/jobs/1";
    const page = await sites({ [url]: await fixture("save-first-step.html") });
    const saved: string[] = [];
    await page.context().route("**/api/candidates", async (route) => {
      saved.push(route.request().method());
      await new Promise((r) => setTimeout(r, 1500)); // "Enviando..." for a while
      await route.fulfill({ body: "{}" });
    });
    const r = await apply(page, url, { dryRun: false, llm: fakeLlm({}).llm });
    expect(saved).toEqual(["POST"]);
    expect(r.outcome).toEqual({ status: "submitted" });
    expect(await events(page)).toContain("submitted:Ada Lovelace - CV.pdf");
  });

  it("stops before anything costly on systems that need an account (Workday)", async () => {
    const url = "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Backend_123";
    const page = await sites({ [url]: "<h1>Backend Developer</h1><button>Apply</button>" });
    const r = await apply(page, url, { dryRun: true, llm: fakeLlm({}).llm });
    expect(r.system).toBe("workday");
    expect(r.outcome.status).toBe("external");
    expect("reason" in r.outcome && r.outcome.reason).toContain("needs an account");
  });

  // BNY: the first form leads to "Register" with a password; that's an account, not a question.
  it("a sign-up page after the first form is a site account, never a question about a password", async () => {
    const url = "https://careers.register-co.com/apply";
    const page = await sites({
      [url]: `<form onsubmit="return false">
        <div id="one"><label for="n">Name *</label><input id="n" required>
          <label for="e">Email *</label><input id="e" type="email" required>
          <button type="button" onclick="document.getElementById('one').hidden = true; document.getElementById('two').hidden = false">Submit</button></div>
        <div id="two" hidden><h2>Register</h2><label for="p">Password *</label><input id="p" type="password" required>
          <button type="button">Register</button></div>
      </form>`,
    });
    const r = await apply(page, url, { dryRun: false, llm: fakeLlm({}).llm });
    expect(r.outcome.status).toBe("external");
    expect("reason" in r.outcome && r.outcome.reason).toContain("log in or create an account");
    expect("questions" in r.outcome && r.outcome.questions).toBeFalsy();
  });

  // ABGi (Teamtailor, French): submit asks for the consent box, and the button is redrawn.
  it("ticks a consent box the page asks for after submit, and presses the redrawn button again", async () => {
    const url = "https://jobs.abgi-like.com/jobs/1";
    const page = await sites({
      [url]: `<main><form onsubmit="return false">
        <label for="n">Nom *</label><input id="n" required>
        <label for="e">E-mail *</label><input id="e" type="email" required>
        <div id="consent" hidden><input type="checkbox" id="c"><label for="c">En me connectant, j'accepte d'avoir lu la Politique de confidentialité</label></div>
        <div id="actions"><button type="button" id="send">Envoyer ma candidature</button></div>
      </form></main>
      <script>
        window.events = [];
        const press = () => {
          const consent = document.getElementById("consent");
          if (!document.getElementById("c").checked) {
            consent.hidden = false;
            document.getElementById("c").required = true;
            // Redrawn, as a framework would: the old element and its marks are gone.
            document.getElementById("actions").innerHTML = '<button type="button" id="send">Envoyer ma candidature</button>';
            document.getElementById("send").onclick = press;
            return;
          }
          window.events.push("sent");
          document.querySelector("main").innerHTML = "<h1>Merci pour votre candidature !</h1>";
        };
        document.getElementById("send").onclick = press;
      </script>`,
    });
    const r = await apply(page, url, { dryRun: false, llm: fakeLlm({}).llm });
    expect(r.outcome).toEqual({ status: "submitted" });
    expect(await events(page)).toEqual(["sent"]);
  });

  // JPMorgan (Oracle's candidate site): email first, then a code sent to it, then the form.
  const ORACLE = "https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1/apply/email";
  const oracle = `<main><div id="email"><h2>Enter your email address.</h2>
      <label for="em">Email Address *</label><input id="em" type="email" required>
      <input type="checkbox" id="t" required><label for="t">I agree with the terms and conditions</label>
      <button type="button" id="n1">Next</button></div>
    <div id="pin" hidden><h2>Confirm your identity</h2><p>Enter the verification code we sent to your email.</p>
      <div role="group" aria-label="Verification code">${[1, 2, 3, 4, 5, 6].map((i) => `<input aria-label="Verification code digit ${i}" maxlength="1" class="d">`).join("")}</div>
      <button type="button" id="n2">Verify</button></div>
    <div id="form" hidden><label for="fn">First Name *</label><input id="fn" required><button type="button" id="go">Submit</button></div></main>
    <script>
      window.events = [];
      const $ = (id) => document.getElementById(id);
      $("n1").onclick = () => { if (!$("em").value || !$("t").checked) return; window.events.push("email:" + $("em").value); $("email").hidden = true; $("pin").hidden = false; };
      $("n2").onclick = () => { const c = [...document.querySelectorAll(".d")].map((d) => d.value).join(""); if (c !== "482913") return; window.events.push("code"); $("pin").hidden = true; $("form").hidden = false; };
      $("go").onclick = () => { window.events.push("sent:" + $("fn").value); document.querySelector("main").innerHTML = "<h1>Thank you for applying</h1>"; };
    </script>`;

  it("an emailed verification code is read from your inbox and typed in, then the form is sent", async () => {
    const page = await sites({ [ORACLE]: oracle });
    let asked: Date | null = null;
    const r = await apply(page, ORACLE, { dryRun: false, llm: fakeLlm({}).llm, code: async (since) => ((asked = since), "482913") });
    expect(r.outcome).toEqual({ status: "submitted" });
    expect(await events(page)).toEqual(["email:ada@example.com", "code", "sent:Ada"]);
    expect(asked).not.toBeNull();
  });

  it("a code that never arrives stops for you to finish on the site, not as a question", async () => {
    const page = await sites({ [ORACLE]: oracle });
    const r = await apply(page, ORACLE, { dryRun: false, llm: fakeLlm({}).llm, code: async () => null });
    expect(r.outcome.status).toBe("needs_attention");
    expect("reason" in r.outcome && r.outcome.reason).toContain("verification code");
    expect("questions" in r.outcome && r.outcome.questions).toBeFalsy();
  });

  // JPMorgan (Oracle): the email page draws seconds after "Apply Now"; looking at once saw nothing.
  it("waits for a form that draws seconds after pressing Apply", async () => {
    const url = "https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/2";
    const page = await sites({
      [url]: `<main><h1>Backend Developer</h1><button id="apply">APPLY NOW</button></main>
        <script>
          window.events = [];
          document.getElementById("apply").onclick = () => setTimeout(() => {
            document.querySelector("main").innerHTML = '<label for="fn">First Name *</label><input id="fn" required><button id="go">Submit</button>';
            document.getElementById("go").onclick = () => { window.events.push("sent:" + document.getElementById("fn").value); document.querySelector("main").innerHTML = "<h1>Thank you for applying</h1>"; };
          }, 2000);
        </script>`,
    });
    const r = await apply(page, url, { dryRun: false, llm: fakeLlm({}).llm });
    expect(r.outcome).toEqual({ status: "submitted" });
    expect(await events(page)).toEqual(["sent:Ada"]);
  });

  // JPMorgan again: the job page itself (and its Apply button) draws seconds after loading.
  it("waits for a job page that draws its Apply button seconds after loading", async () => {
    const url = "https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/3";
    const page = await sites({
      [url]: `<main></main>
        <script>
          window.events = [];
          setTimeout(() => {
            document.querySelector("main").innerHTML = '<h1>Backend Developer</h1><button id="apply">APPLY NOW</button>';
            document.getElementById("apply").onclick = () => {
              document.querySelector("main").innerHTML = '<label for="fn">First Name *</label><input id="fn" required><button id="go">Submit</button>';
              document.getElementById("go").onclick = () => { window.events.push("sent:" + document.getElementById("fn").value); document.querySelector("main").innerHTML = "<h1>Thank you for applying</h1>"; };
            };
          }, 2500);
        </script>`,
    });
    const r = await apply(page, url, { dryRun: false, llm: fakeLlm({}).llm });
    expect(r.outcome).toEqual({ status: "submitted" });
    expect(await events(page)).toEqual(["sent:Ada"]);
  });

  // Ledgebrook: a careers listing whose only "Submit" is the newsletter's.
  it("never presses a newsletter's Submit for the application's", async () => {
    const url = "https://www.listing-co.com/careers";
    const page = await sites({
      [url]: `<main><h1>Open Positions</h1><a href="/job/1">Full Stack Engineer</a>
        <form aria-label="Newsletter Form" onsubmit="window.events.push('newsletter'); return false"><input type="email" placeholder="Business email *"><input type="submit" value="Submit"></form></main>
        <script>window.events = [];</script>`,
    });
    const r = await apply(page, url, { dryRun: false, llm: fakeLlm({}, () => ({ action: "stop", ref: null, reason: "only a list of jobs" })).llm });
    expect(r.outcome.status).toBe("needs_attention");
    expect(await events(page)).toEqual([]);
  });

  // JPMorgan: Next on the email page escalates an "invisible" hCaptcha to a challenge.
  it("a captcha challenge that Next sets off stops for you as a captcha", async () => {
    const url = "https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/4/apply/email";
    const page = await sites({
      [url]: `<main><label for="em">Email Address *</label><input id="em" type="email" required>
        <button id="next">Next</button></main>
        <script>
          // Like hCaptcha: the challenge frame waits off screen, and slides in seconds after Next.
          const f = document.createElement("iframe");
          f.title = "hCaptcha challenge";
          f.src = "https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=challenge&size=invisible";
          f.style = "position:absolute;top:-9999px;left:1px;width:300px;height:150px;border:0;visibility:hidden";
          document.body.appendChild(f);
          document.getElementById("next").onclick = () => setTimeout(() => {
            f.style = "position:fixed;top:150px;left:440px;width:400px;height:600px;border:0";
          }, 2500);
        </script>`,
    });
    const r = await apply(page, url, { dryRun: false, llm: fakeLlm({}).llm });
    expect(r.outcome.status).toBe("needs_attention");
    expect("reason" in r.outcome && r.outcome.reason).toMatch(/captcha/);
  });

  // A way in a text summary can't describe: an icon-only button.
  const ICONS = "https://careers.icon-co.com/jobs/9";
  const icons = `<main><h1>Backend Developer</h1><p>Press the paper plane to apply.</p>
      <a href="/jobs">All jobs</a>
      <button id="go" aria-describedby="x"><svg width="24" height="24"><path d="M2 21l21-9L2 3v7l15 2-15 2z"></path></svg></button></main>
    <script>
      window.events = [];
      document.getElementById("go").onclick = () => {
        document.querySelector("main").innerHTML = '<label for="fn">First Name *</label><input id="fn" required><label for="cv">Resume *</label><input id="cv" type="file" required><button id="send">Send application</button>';
        document.getElementById("send").onclick = () => { window.events.push("sent:" + document.getElementById("fn").value); document.querySelector("main").innerHTML = "<h1>Thank you for applying</h1>"; };
      };
    </script>`;
  // Text only: no way on. With the screenshot and page text: the icon button.
  const looks: Navigate = (snapshot) => {
    const ref = (name: string) =>
      snapshot
        .split("\n")
        .find((l) => l.endsWith(` button "${name}"`))
        ?.split(" ")[0] ?? null;
    if (snapshot.includes("Send application")) return /empty$/m.test(snapshot) ? { action: "fill", ref: null, reason: "empty" } : { action: "submit", ref: ref("Send application"), reason: "done" };
    if (!snapshot.includes("<visible-text>")) return { action: "stop", ref: null, reason: "no apply button", stopped: "nothing" };
    return { action: "click", ref: ref("(icon, no text)"), reason: "the paper plane button applies" };
  };

  it("when the AI is stuck on text it sees the page, and the run is tagged as needing that", async () => {
    const page = await sites({ [ICONS]: icons });
    const { llm, calls } = fakeLlm({}, looks);
    const r = await apply(page, ICONS, { dryRun: false, llm });
    expect(r.outcome).toEqual({ status: "submitted" });
    expect(await events(page)).toEqual(["sent:Ada"]);
    expect(r.level).toBe("ai_vision");
    expect(calls.navigate).toBeGreaterThan(1);
  });

  it("with seeing the page off, it stops where text alone found no way, tagged as the AI", async () => {
    const page = await sites({ [ICONS]: icons });
    const r = await apply(page, ICONS, { dryRun: false, llm: fakeLlm({}, looks).llm, seePage: false });
    expect(r.outcome.status).toBe("needs_attention");
    expect(r.level).toBe("ai");
  });

  it("stops on a captcha", async () => {
    const url = "https://careers.captcha-co.com/apply";
    const page = await sites({ [url]: await fixture("captcha.html") });
    const r = await apply(page, url, { dryRun: true, llm: fakeLlm({}).llm });
    expect(r.outcome.status).toBe("needs_attention");
    expect("reason" in r.outcome && r.outcome.reason).toContain("captcha");
  });

  it("an invisible reCAPTCHA (Greenhouse's corner badge) isn't a captcha to solve", async () => {
    const badge =
      '<div class="grecaptcha-badge" style="width:256px;height:60px;position:fixed;bottom:14px;right:-186px"><iframe title="reCAPTCHA" width="256" height="60" src="https://www.google.com/recaptcha/enterprise/anchor?k=x&size=invisible"></iframe></div>';
    const page = await sites({ [GREENHOUSE]: (await fixture("greenhouse.html")).replace("</body>", `${badge}</body>`) });
    const r = await apply(page, GREENHOUSE, { dryRun: true, llm: fakeLlm({}).llm });
    expect(r.outcome).toEqual({ status: "dry_run" });
  });

  it("AI fallback: navigates a site the rules can't read, learns a rule, and the rule replays with zero AI calls", async () => {
    const store = memoryRuleStore();
    // The model only picks refs; it never sees or writes values.
    const navigate: Navigate = (snapshot) => {
      const ref = (name: string) => snapshot.match(new RegExp(`(c\\d+) button "${name}`))?.[1] ?? null;
      if (snapshot.includes("Form fields:\n(none)")) return { action: "click", ref: ref("Let's do this"), reason: "opens the form" };
      if (/ empty$/m.test(snapshot)) return { action: "fill", ref: null, reason: "fields are empty" };
      return { action: "submit", ref: ref("Ship it"), reason: "form is complete" };
    };

    const first = fakeLlm({}, navigate);
    let page = await sites({ [ODDBALL]: await fixture("oddball.html") });
    const learned = await apply(page, ODDBALL, { dryRun: true, llm: first.llm, store });
    expect(learned.outcome).toEqual({ status: "dry_run" });
    expect(first.calls.navigate).toBe(3);
    expect(store.rules).toHaveLength(1);
    expect(store.rules[0]).toMatchObject({ domain: "jobs.oddball.io", status: "draft", source: "ai" });

    // Replayed in a dry run: no AI, and the draft becomes active.
    const second = fakeLlm({});
    page = await sites({ [ODDBALL]: await fixture("oddball.html") });
    expect((await apply(page, ODDBALL, { dryRun: true, llm: second.llm, store })).outcome).toEqual({ status: "dry_run" });
    expect(second.calls.navigate).toBe(0);
    expect(store.rules[0]!.status).toBe("active");

    // And for real.
    const third = fakeLlm({});
    page = await sites({ [ODDBALL]: await fixture("oddball.html") });
    expect((await apply(page, ODDBALL, { dryRun: false, llm: third.llm, store })).outcome).toEqual({ status: "submitted" });
    expect(third.calls.navigate).toBe(0);
    expect(await events(page)).toContain("submitted:Ada,Ada Lovelace - CV.pdf");
  });

  it("assisted: when neither rules, the generic flow nor the AI get through, the form is left open for you", async () => {
    const page = await sites({ [ODDBALL]: await fixture("oddball.html") });
    const r = await apply(page, ODDBALL, { dryRun: true, llm: fakeLlm({}, () => ({ action: "stop", ref: null, reason: "unclear" })).llm });
    expect(r.outcome).toMatchObject({ status: "needs_attention", keepOpen: true });
  });

  it("a learned rule that stops fitting is disabled after 3 failures in a row, and the built-in one takes over", async () => {
    const store = memoryRuleStore([
      { id: "broken", domain: "boards.greenhouse.io", system: "greenhouse", status: "active", source: "ai", steps: [{ action: "click", target: { name: "^Nope$" } }] },
    ]);
    for (let i = 0; i < 3; i++) {
      const page = await sites({ [GREENHOUSE]: await fixture("greenhouse.html") });
      expect((await apply(page, GREENHOUSE, { dryRun: true, llm: fakeLlm({}).llm, store })).outcome).toEqual({ status: "dry_run" });
    }
    expect(store.rules[0]!.status).toBe("disabled");
  });
});

describe("hiring systems", () => {
  it("a company's application hosted on a hiring system (JazzHR, Google Forms) isn't leaving its site", () => {
    expect(hiringHost("fusionauth.applytojob.com")).toBe(true);
    expect(hiringHost("forms.gle")).toBe(true);
    expect(hiringHost("acme.breezy.hr")).toBe(true);
    expect(hiringHost("www.facebook.com")).toBe(false);
    expect(hiringHost("notapplytojob.com")).toBe(false);
  });

  it("detects the system from the URL or the embedding page", () => {
    expect(detectSystem("https://jobs.lever.co/acme/1/apply")).toBe("lever");
    expect(detectSystem("https://jobs.ashbyhq.com/acme/1")).toBe("ashby");
    expect(detectSystem("https://acme.wd3.myworkdayjobs.com/x")).toBe("workday");
    expect(detectSystem("https://careers.acme.com/job/1", '<iframe src="https://boards.greenhouse.io/embed/job_app?for=acme">')).toBe("greenhouse");
    expect(detectSystem("https://careers.acme.com/job/1")).toBe("other");
    expect(sameSite("jobs.acme.com", "careers.acme.com")).toBe(true);
    expect(sameSite("jobs.acme.com", "evil.example")).toBe(false);
  });
});

describe("closed postings and staying on the job", () => {
  it("reads the posting id from Greenhouse, Lever and Ashby URLs", () => {
    expect(jobIdOf("https://job-boards.greenhouse.io/perform-careers/jobs/4415694436?gh_src=x")).toBe("4415694436");
    expect(jobIdOf("https://jobs.ashbyhq.com/nubank/337d4f8b-ae2a-40e7-988d-bfee874b56ca/application")).toBe("337d4f8b-ae2a-40e7-988d-bfee874b56ca");
    expect(jobIdOf("https://job-boards.greenhouse.io/perform-careers?error=true")).toBeNull();
  });

  it("knows a closed posting: Greenhouse's error redirect, or the page saying so", () => {
    expect(closedPosting("https://job-boards.greenhouse.io/perform-careers?error=true", "Current openings")).toBe(true);
    expect(closedPosting("https://careers.acme.com/42", "Esta búsqueda ya no está disponible")).toBe(true);
    expect(closedPosting("https://careers.acme.com/42", "Apply for this job")).toBe(false);
  });

  it("a Greenhouse job that redirects to the board is cancelled as closed, before anything else", async () => {
    const board = "https://job-boards.greenhouse.io/acme?error=true";
    const page = await sites({ [board]: '<h1>Current openings</h1><a href="https://job-boards.greenhouse.io/acme/jobs/999">Data Engineer</a>' });
    const opened = await openCompanySite(page, { url: board, dir, log: () => {}, store: memoryRuleStore(), pace: 0 });
    expect(opened.done?.outcome).toMatchObject({ status: "cancelled" });
    expect(opened.done?.outcome && "reason" in opened.done.outcome && opened.done.outcome.reason).toMatch(/no longer accepts/);
  });
});
