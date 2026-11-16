import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { LlmProvider } from "@jf/core/llm";
import type { AutomationLevel, FormAnswer } from "@jf/db";
import type { Locator, Page } from "playwright";
import { similarity, stopFor, type FormField, type Resolution } from "./answer.ts";
import { checkPage } from "./check.ts";
import { hostOf, jobIdOf, sameSite } from "./systems.ts";
import { errorQuestions, fill, OptionError, readFields, RE, uploadTo, type EasyApplyOutcome, type UnansweredQuestion } from "./easy-apply.ts";

/**
 * Filling the visible form on a company's application page: the same field reader,
 * answerer, uploads and option clicking as Easy Apply, on the whole page instead of
 * LinkedIn's dialog. Shared by the rule interpreter, the generic flow and the AI fallback.
 */

export interface SiteRun {
  page: Page;
  dir: string;
  log: (message: string) => void;
  cvPath: string;
  dryRun: boolean;
  answer: (fields: FormField[]) => Promise<Resolution[]>;
  document?: (question: string) => Promise<string | null>;
  code?: (since: Date) => Promise<string | null>;
  answers: FormAnswer[];
  screenshots: string[];
  /** Step counter for screenshot and snapshot names. */
  step: number;
  cvUploaded: boolean;
  /** Upload questions already given a file. */
  uploaded: Set<string>;
  /** The posting's id where the run started (null where URLs don't carry one). */
  jobId: string | null;
  /** Dry run: requests to the company that would have sent something, held back. */
  held: string[];
  /** For looking at the page after a submit it can't read (checkPage). */
  llm?: LlmProvider;
  /** A handoff's refill (CompanySiteOptions.prefill): a captcha doesn't stop it. */
  prefill?: boolean;
  /** How far up it has had to go so far: saved route, standard flow, AI, AI with a screenshot. */
  level: AutomationLevel;
  /** The AI navigator may see a screenshot when stuck. */
  seePage?: boolean;
}

/** What ends a run: sent, stopped before sending (dry run), or a person has to look. */
export type SiteOutcome = Extract<EasyApplyOutcome, { status: "submitted" | "dry_run" | "needs_attention" | "external" | "cancelled" }>;

// Validation and confirmation texts on company sites, English and Spanish.
export const SITE = {
  sent: /thank you for (applying|your (application|interest))|thanks for applying|application (has been |was )?(received|submitted|sent)|we('ve| have) received your application|gracias por (postularte|tu postulaci[oó]n|aplicar|tu inter[eé]s)|(postulaci[oó]n|solicitud) (fue )?(enviada|recibida)|recibimos tu (postulaci[oó]n|solicitud)|merci (pour|de) votre candidature|candidature (a (bien )?été |bien )?(envoy[ée]e|re[çc]ue|transmise)|nous avons (bien )?re[çc]u votre candidature|obrigad[oa] (por (se candidatar|sua candidatura|aplicar))|candidatura (foi )?(enviada|recebida)/i,
  cookies: /^(accept( all)?( cookies)?|allow( all)?( cookies)?|i agree|agree|got it|ok|aceptar( todo| todas)?( las cookies)?|acepto|entendido|de acuerdo|permitir( todas)?)$/i,
  openForm: /^(apply( now| here| for this (job|position|role))?|i'?m interested|postular(me|se)?( ahora)?|aplicar( ahora)?( a (este|esta) (empleo|puesto|oferta|b[uú]squeda))?|quiero postularme|solicitar( empleo)?)$/i,
  next: /^(next|continue|save (and|&) continue|verify|confirm|siguiente|continuar|guardar y continuar|verificar|confirmar|suivant|continuer|valider|v[ée]rifier|pr[óo]ximo|avan[çc]ar)\b/i,
  submit: /^(submit( (your )?application)?|send( application)?|apply|complete application|enviar( (mi |la )?(postulaci[oó]n|solicitud))?|postular(me|se)?|finalizar( postulaci[oó]n)?|envoyer( ma candidature)?|postuler|soumettre( ma candidature)?|enviar candidatura|candidatar(-se)?)$/i,
};

export const body = (page: Page) => page.locator("body");

/**
 * Dry run: let the page load anything, but never send anything. Every POST/PUT/PATCH/DELETE
 * is dropped, and the ones to the company's own site (not analytics) are kept in `held`,
 * so a "Continue" that saves your details shows up as the place a dry run must stop.
 */
export async function holdSends(run: SiteRun) {
  await run.page.route("**/*", (route) => {
    const req = route.request();
    if (/^(GET|HEAD|OPTIONS)$/i.test(req.method()) || graphqlRead(req.postData())) return route.fallback();
    if (req.resourceType() === "document" || sameSite(hostOf(req.url()), hostOf(run.page.url()))) run.held.push(`${req.method()} ${req.url()}`);
    return route.abort();
  });
}

/** A GraphQL request that only reads (Ashby loads its whole form this way): queries, no mutation. */
function graphqlRead(body: string | null): boolean {
  if (!body) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    const ops = Array.isArray(parsed) ? parsed : [parsed];
    return ops.every((op) => {
      const q = (op as { query?: unknown })?.query;
      return typeof q === "string" && !/^\s*mutation\b/.test(q) && /^\s*(query\b|\{)/.test(q);
    });
  } catch {
    return false;
  }
}

const BUSY = /^(sending|submitting|saving|loading|please wait|enviando|guardando|cargando|procesando|espere)\b/i;

/** After pressing Next: wait for the page to finish saving and loading the next step. */
export async function settle(run: SiteRun) {
  await run.page.waitForLoadState("domcontentloaded").catch(() => {});
  await run.page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  for (let i = 0; i < 40; i++) {
    const busy = await run.page.getByRole("button", { name: BUSY }).first().isVisible().catch(() => false);
    if (!busy) break;
    await run.page.waitForTimeout(500);
  }
  await run.page.waitForTimeout(500);
}

/** Press a Next-type button. In a dry run, an outcome when that would have sent your details. */
export async function advance(run: SiteRun, button: Locator): Promise<SiteOutcome | null> {
  const before = run.held.length;
  const captcha = async () => {
    await shot(run, "captcha");
    return { status: "needs_attention" as const, reason: `The site showed a captcha after Next; solve it and finish at ${run.page.url()}` };
  };
  // A click a challenge covers (pressed again under it) is that captcha, not a failure.
  const clicked = await button.click({ timeout: 15_000 }).then(
    () => null,
    async (e: unknown) => {
      if (await visibleCaptcha(run.page)) return "captcha" as const;
      throw e;
    },
  );
  if (clicked === "captcha" && !run.prefill) return captcha();
  await settle(run);
  // A challenge that pressing Next set off (JPMorgan's email page) slides in seconds later: yours to solve.
  if (!run.prefill && (await captchaAppears(run.page))) return captcha();
  if (!run.dryRun || run.held.length === before) return null;
  run.log(`Dry run: this step sends your details to the company (${run.held[before]}); stopped here`);
  await shot(run, `step-${run.step}-would-send`);
  return { status: "dry_run" };
}

export function record(run: SiteRun, a: FormAnswer) {
  const i = run.answers.findIndex((x) => x.question === a.question);
  if (i === -1) run.answers.push(a);
  else run.answers[i] = a;
}

/** A screenshot of the page (or one element), kept with the application; its path, or null if it failed. */
export async function shot(run: SiteRun, name: string, target?: Locator): Promise<string | null> {
  const file = `${String(run.screenshots.length + 1).padStart(2, "0")}-site-${name}.png`;
  try {
    await (target ?? run.page).screenshot({ path: path.join(run.dir, file), fullPage: !target });
    run.screenshots.push(file);
    return path.join(run.dir, file);
  } catch {
    // A failed screenshot shouldn't fail the application.
    return null;
  }
}

/** The page's markup at this step, for diagnosing what wasn't recognised. */
export async function snapshot(run: SiteRun, name: string) {
  await writeFile(path.join(run.dir, `site-step-${run.step}-${name}.html`), await run.page.content().catch(() => "")).catch(() => {});
}

/**
 * The questions a page flags as needing an answer ("required", "obligatorio"). Not a box for
 * an emailed code: its instructions ("Enter the verification code…") read like a validation
 * message, and the code comes from your inbox on the next step, not from you.
 */
export async function pageErrors(run: SiteRun) {
  return (await errorQuestions(body(run.page))).filter((q) => !CODE_FIELD.test(q.question));
}

/** The questions a page flags after a submit/next, as a needs-attention outcome. */
export async function flagged(run: SiteRun, fallback: string): Promise<SiteOutcome> {
  const qs = await pageErrors(run);
  await shot(run, `step-${run.step}-errors`);
  if (!qs.length) return { status: "needs_attention", reason: fallback };
  return { status: "needs_attention", reason: `The site says these need an answer: ${qs.map((q) => q.question).join("; ")}`, questions: qs };
}

/**
 * A button the site keeps disabled after filling (usually a required field or box it
 * still wants), as a needs-attention outcome naming what's still empty. Null when enabled.
 */
export async function disabledButton(run: SiteRun, button: Locator): Promise<SiteOutcome | null> {
  for (let i = 0; i < 6; i++) {
    if (await button.isEnabled().catch(() => true)) return null;
    await run.page.waitForTimeout(500);
  }
  const name = (await button.innerText().catch(() => "")).trim() || "Continue";
  const empty = (await readFields(body(run.page))).filter((f) => f.kind !== "file" && f.label && !f.value).map((f) => f.label);
  await shot(run, `step-${run.step}-disabled`);
  return {
    status: "needs_attention",
    reason: `"${name}" stayed disabled after filling the form${empty.length ? `; still empty: ${empty.join("; ")}` : ""}.`,
  };
}

/**
 * Fields on a careers page that aren't part of the application: search boxes, newsletter
 * sign-ups, and employee logins ("¿Ya trabajas en belo?" asks for an email "sin dominio").
 */
export const NOT_APPLICATION = /search|buscar|list filter|(analytics|personali[sz]ation|advertising|functional|performance|statistics|preferences) (consent|cookies)|newsletter|bolet[ií]n|marketing|cookie|suscrib|subscribe|sin dominio|without (the )?domain|employee|empleado|ya trabajas/i;

/**
 * Part of the application, not the page around it: a labelled field that isn't a newsletter,
 * search or employee-login one, by its label or by the form it sits in (Ledgebrook's
 * "Business email" is in a "Newsletter Form"), and not a list filter ("All locations").
 */
export const applicationField = (f: FormField) =>
  !!f.label &&
  !NOT_APPLICATION.test(f.label) &&
  !NOT_APPLICATION.test(f.scope ?? "") &&
  !(f.kind === "select" && FILTER_OPTION.test(f.options[0]?.trim() ?? ""));

/** A list filter's first choice, "show everything" ("All locations"); never "All of the above". */
const FILTER_OPTION = /^(all|todos|todas|tous|toutes)\b(?!.*\b(above|anteriores|ci-dessus|acima)\b)/i;

/** Fields worth answering: part of the application, not uploads, not "follow us". */
const answerable = (f: FormField) => f.kind !== "file" && !RE.follow.test(f.label) && applicationField(f);

const LOADING = /^(cargando|loading)\b.*(formulario|form|solicitud|application)/i;

/** A form the site is still loading ("Cargando formulario de solicitud"): wait for it, up to 15 s. */
/**
 * Wait for a single-page site to draw: a form field, or an "Apply" button to open one.
 * Oracle's candidate sites (JPMorgan) draw the job page and the form seconds after
 * loading; looking at once found an empty page and gave up. Up to ~10 s, less as soon
 * as something shows.
 */
export async function formShown(page: Page, opts: { orApply?: boolean } = {}) {
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(500);
    const field = page.locator("input:visible:not([type=hidden]):not([type=submit]):not([type=button]), select:visible, textarea:visible, [role=radio]:visible").first();
    if (await field.isVisible().catch(() => false)) break;
    // Waiting for the page itself (not after pressing Apply, whose button may linger): its Apply button counts.
    if (!opts.orApply) continue;
    const open = page.getByRole("button", { name: SITE.openForm }).or(page.getByRole("link", { name: SITE.openForm })).first();
    if (await open.isVisible().catch(() => false)) break;
  }
  await formLoaded(page);
}

export async function formLoaded(page: Page) {
  for (let i = 0; i < 30; i++) {
    if (!(await page.getByText(LOADING).first().isVisible().catch(() => false))) return;
    await page.waitForTimeout(500);
  }
}

/**
 * Fill everything visible on the page: the CV where a CV is asked for, saved documents
 * for other uploads, and every other field from the answerer. Null when done; an outcome
 * when a person has to step in (unknown required question or upload, a choice that
 * wouldn't stick). Returns how many fields were filled otherwise.
 */
/**
 * A page asking for a password is a sign-in or sign-up, wherever it shows up (BNY's comes
 * after the first form is sent): it needs an account with the site, not an answer from you.
 */
async function accountWall(run: SiteRun): Promise<SiteOutcome | null> {
  if (!(await run.page.locator("input[type=password]").first().isVisible().catch(() => false))) return null;
  await shot(run, "account");
  return { status: "external", reason: `The site asks you to log in or create an account; apply yourself at ${run.page.url()}` };
}

/** A box for the one-time code a site just emailed (Oracle: "Enter the verification code"). */
const CODE_FIELD = /verification code|verify|\bpin\b|one[- ]time|passcode|security code|access code|enter (the )?code|c[oó]digo( de verificaci[oó]n)?|code de v[ée]rification/i;

/**
 * Fill the code a site emailed, from your inbox: one box, or one box per digit. Null when
 * the page asks for none; an outcome when it asks and no code came.
 */
async function emailedCode(run: SiteRun, fields: FormField[]): Promise<SiteOutcome | { filled: number } | null> {
  const boxes = fields.filter((f) => (f.kind === "text" || f.kind === "number") && CODE_FIELD.test(f.label) && !f.value);
  if (!boxes.length) return null;
  run.log("The site emailed a verification code; reading it from your inbox");
  // The email was set off by the step just before this one.
  const code = run.code ? await run.code(new Date(Date.now() - 3 * 60_000)).catch(() => null) : null;
  if (!code) {
    await shot(run, "code");
    return { status: "needs_attention", reason: `The site emailed a verification code that didn't arrive in your inbox in time; finish it at ${run.page.url()}` };
  }
  const perDigit = boxes.length > 1 && boxes.length === code.length;
  for (const [i, f] of boxes.entries()) {
    if (!perDigit && i > 0) break;
    await fill(run.page.locator("body"), f, perDigit ? code[i]! : code);
  }
  record(run, { question: boxes[0]!.label, answer: "(the code from your email)", source: "contact" });
  return { filled: perDigit ? boxes.length : 1 };
}

export async function fillPage(run: SiteRun): Promise<{ filled: number } | SiteOutcome> {
  const wall = await accountWall(run);
  if (wall) return wall;
  const root = body(run.page);
  const fields = await readFields(root);
  await snapshot(run, "form");
  const coded = await emailedCode(run, fields);
  if (coded) return coded;
  let filled = 0;

  for (const f of fields.filter((x) => x.kind === "file")) {
    const isResume = RE.resume.test(f.label);
    if ((isResume && run.cvUploaded) || run.uploaded.has(f.label)) continue;
    const doc = isResume
      ? { path: run.cvPath, source: "cv" as const }
      : await run.document?.(f.label).then((p) => p && { path: p, source: "screening" as const });
    if (doc) {
      run.log(isResume ? "Uploading your tailored CV" : `Uploading ${path.basename(doc.path)}`);
      await uploadTo(root.locator(`[data-jf-key="${f.key}"]`), doc.path);
      record(run, { question: f.label || "Resume", answer: path.basename(doc.path), source: doc.source });
      if (isResume) run.cvUploaded = true;
      run.uploaded.add(f.label);
      filled++;
    } else if (f.required) {
      await shot(run, `step-${run.step}-file`);
      const question: UnansweredQuestion = { question: f.label, kind: "file", options: [] };
      return {
        status: "needs_attention",
        reason: `It asks you to upload: ${f.label}. Upload it once under Profile → Form answers and it'll be used here and in later applications.`,
        questions: [question],
      };
    }
  }

  const toFill = fields.filter(answerable);
  if (!toFill.length) return { filled };
  run.log(`Filling ${toFill.length} field${toFill.length === 1 ? "" : "s"}`);
  const resolved = await run.answer(toFill);
  const stop = stopFor(toFill, resolved);
  if (stop) {
    await shot(run, `step-${run.step}-unanswered`);
    return { status: "needs_attention", ...stop };
  }
  const done = await fillResolved(run, toFill, resolved);
  return typeof done === "number" ? { filled: filled + done } : done;
}

/** Put the answers in their fields; how many were filled, or an outcome when a choice wouldn't stick. */
async function fillResolved(run: SiteRun, fields: FormField[], resolved: Resolution[]): Promise<number | SiteOutcome> {
  const root = body(run.page);
  let filled = 0;
  for (const r of resolved) {
    const f = fields.find((x) => x.key === r.key)!;
    if (r.value === null) continue;
    // Re-read and find the field by question: filling can re-render parts of the page.
    const target = (await readFields(root)).find((x) => x.label === f.label && x.kind === f.kind) ?? f;
    // Locked by the site (already sent, or not editable): nothing to fill.
    if (!(await root.locator(`[data-jf-key="${target.key}"]`).first().isEnabled().catch(() => true))) continue;
    try {
      const value = await fill(root, target, r.value);
      record(run, { question: f.label, answer: value, source: r.source, basis: "basis" in r ? r.basis : undefined });
      filled++;
    } catch (e) {
      if (!(e instanceof OptionError)) throw e;
      await shot(run, `step-${run.step}-choice`);
      return { status: "needs_attention", reason: e.message };
    }
  }
  return filled;
}

/** Keys (data-jf-key) of fields the page marks invalid: the browser's own validity, or aria-invalid. */
async function invalidKeys(page: Page): Promise<Set<string>> {
  const keys = await page
    .locator("[data-jf-key]")
    .evaluateAll((els) =>
      els
        .filter((el) => el.matches(":invalid, [aria-invalid=true]") || !!el.querySelector(":invalid, [aria-invalid=true]"))
        .map((el) => el.getAttribute("data-jf-key") ?? ""),
    )
    .catch(() => [] as string[]);
  return new Set(keys.filter(Boolean));
}

/** A field label the AI read off the screenshot, matched to the one read from the page. */
const sameLabel = (seen: string, label: string) => {
  const a = seen.toLowerCase().replace(/[*:]/g, "").trim();
  const b = label.toLowerCase().replace(/[*:]/g, "").trim();
  return a === b || (a.length > 3 && (b.includes(a) || a.includes(b))) || similarity(a, b) >= 0.6;
};

const confirmed = (run: SiteRun, confirmation: RegExp) =>
  run.page
    .getByText(confirmation)
    .first()
    .waitFor({ timeout: 20_000 })
    .then(() => true)
    .catch(() => false);

/**
 * After a submit the page didn't confirm and showed no "required" message it could read:
 * fields still marked invalid or required and empty (from the page itself, no AI), else
 * what the AI sees on the screenshot. Fields it names are answered from the profile and
 * Submit is pressed again, twice at most. Null when there's nothing it can fix (with what
 * the page said, for the reason).
 */
async function lookAgain(run: SiteRun, button: Locator, confirmation: RegExp): Promise<SiteOutcome | { said: string }> {
  let said = "";
  for (let round = 1; round <= 2; round++) {
    const wall = await accountWall(run);
    if (wall) return wall;
    const fields = (await readFields(body(run.page))).filter(answerable);
    const invalid = await invalidKeys(run.page);
    let wrong = fields.filter((f) => invalid.has(f.key) || (f.required && !f.value));
    const screenshot = await shot(run, `after-submit${round > 1 ? `-${round}` : ""}`);
    if (!wrong.length && run.llm && screenshot) {
      const seen = await checkPage(run.llm, screenshot, fields.map((f) => f.label)).catch((e) => {
        run.log(`Couldn't have the page checked: ${e instanceof Error ? e.message : e}`);
        return null;
      });
      if (!seen) break;
      said = seen.message;
      run.log(`The page after submitting: ${seen.state}. ${seen.message}`);
      if (seen.state === "sent") return { status: "submitted" };
      if (seen.state === "captcha") {
        return { status: "needs_attention", reason: `The site showed a captcha when submitting, so it wasn't sent; apply yourself at ${run.page.url()}` };
      }
      if (seen.state !== "fields") break;
      wrong = fields.filter((f) => seen.fields.some((s) => sameLabel(s, f.label)));
      if (!wrong.length) {
        return {
          status: "needs_attention",
          reason: `The site wants: ${seen.fields.join("; ")}, and the form has no field by that name it could fill. Finish it at ${run.page.url()}`,
        };
      }
    }
    if (!wrong.length) break;
    run.log(`The page still wants: ${wrong.map((f) => f.label).join("; ")}. Filling them and submitting again`);
    const resolved = await run.answer(wrong);
    // Every field here is one the page wants, so each is treated as required.
    const stop = stopFor(
      wrong.map((f) => ({ ...f, required: true })),
      resolved,
    );
    if (stop) return { status: "needs_attention", ...stop };
    const filled = await fillResolved(run, wrong, resolved);
    if (typeof filled !== "number") return filled;
    // The site may have redrawn the form: the pinned button, else whichever submit button it has now.
    const again = (await button.count()) ? button : run.page.getByRole("button", { name: SITE.submit }).first();
    // No submit button left at all: the page moved on, so whether it went through is for the confirmation check.
    if (!(await again.count())) break;
    const pressed = await again
      .click({ timeout: 10_000 })
      .then(() => true)
      .catch(() => again.click({ force: true, timeout: 10_000 }).then(() => true, () => false));
    if (!pressed) break;
    if (await confirmed(run, confirmation)) {
      await shot(run, "sent");
      return { status: "submitted" };
    }
    if ((await pageErrors(run)).length) return await flagged(run, "The site rejected an answer");
  }
  return { said };
}

/**
 * Press the final submit button, or in a dry run stop just before it. Sent only when the
 * page confirms it ("Thank you for applying" or the rule's own expected text).
 */
export async function submit(run: SiteRun, button: Locator, expect?: RegExp): Promise<SiteOutcome> {
  const stuck = await disabledButton(run, button);
  if (stuck) return stuck;
  await shot(run, "review");
  if (run.dryRun) {
    run.log("Dry run: everything is filled in; not submitting");
    return { status: "dry_run" };
  }
  run.log("Submitting");
  // Pinned with a mark of its own: the navigator's refs are redrawn whenever it looks again,
  // and pressing submit a second time (lookAgain) needs the same button (ABGi's "c9").
  await button.evaluate((el) => el.setAttribute("data-jf-submit", "")).catch(() => {});
  button = run.page.locator("[data-jf-submit]").first();
  // Something drawn over the button (a sticky banner, a chat bubble): press it through that.
  await button.click({ timeout: 10_000 }).catch(() => button.click({ force: true }));
  const confirmation = expect ?? SITE.sent;
  if (await confirmed(run, confirmation)) {
    await shot(run, "sent");
    return { status: "submitted" };
  }
  // A captcha that only appears on submit (Ashby): it wasn't sent, and solving it is yours.
  if (await visibleCaptcha(run.page)) {
    await shot(run, "captcha-on-submit");
    return { status: "needs_attention", reason: `The site showed a captcha when submitting, so it wasn't sent; apply yourself at ${run.page.url()}` };
  }
  // Still on the form with "required" messages: those are questions to answer.
  if ((await pageErrors(run)).length) return await flagged(run, "The site rejected an answer");
  const looked = await lookAgain(run, button, confirmation);
  if ("status" in looked) return looked;
  return {
    status: "needs_attention",
    reason: `Submitted, but the site didn't confirm it${looked.said ? ` (the page: "${looked.said}")` : ""}. Check the company's page or your email.`,
  };
}

/**
 * A captcha you'd have to solve: a visible reCAPTCHA checkbox or challenge, hCaptcha or
 * Turnstile. Invisible reCAPTCHA (Greenhouse puts one on every form, shown only as a
 * corner badge) scores the visit in the background and asks nothing, so it doesn't count.
 */
/**
 * Whether a captcha challenge comes up within a few seconds. Only waits on a page that has
 * a captcha frame at all (hidden, ready to escalate), so other pages aren't slowed down.
 */
async function captchaAppears(page: Page, ms = 6_000): Promise<boolean> {
  const armed = await page
    .evaluate(() => Array.from(document.querySelectorAll("iframe")).some((f) => /recaptcha|hcaptcha|turnstile|challenges\.cloudflare/i.test(f.src + " " + f.title)))
    .catch(() => false);
  for (let waited = 0; ; waited += 500) {
    if (await visibleCaptcha(page)) return true;
    if (!armed || waited >= ms) return false;
    await page.waitForTimeout(500);
  }
}

async function visibleCaptcha(page: Page): Promise<boolean> {
  return page
    .evaluate(() =>
      Array.from(document.querySelectorAll("iframe")).some((f) => {
        const src = f.src || "";
        if (!/recaptcha|hcaptcha|turnstile|challenges\.cloudflare/i.test(src + " " + f.title)) return false;
        if (f.closest(".grecaptcha-badge")) return false;
        const r = f.getBoundingClientRect();
        const style = getComputedStyle(f);
        if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
        // On screen, not parked out of view the way background ones wait (top: -10000px).
        if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return false;
        // An "invisible" captcha that escalated to a challenge (JPMorgan's hCaptcha, "click the
        // matching shapes") keeps size=invisible in its URL: what counts is a challenge-sized frame.
        return /size=invisible/.test(src) ? r.width > 150 && r.height > 150 : r.width > 20 && r.height > 20;
      }),
    )
    .catch(() => false);
}

/** The page moved to a different posting on the same hiring system: stop rather than apply there. */
export async function offJob(run: SiteRun): Promise<SiteOutcome | null> {
  const now = jobIdOf(run.page.url());
  if (!run.jobId || !now || now === run.jobId) return null;
  await shot(run, "other-job");
  return { status: "needs_attention", reason: `The site moved to a different job posting (${run.page.url()}); stopped there.` };
}

/** Dismiss a cookie banner if there is one (the accept button; it never blocks a run). */
export async function dismissCookies(page: Page) {
  const accept = page.getByRole("button", { name: SITE.cookies }).first();
  if (await accept.isVisible().catch(() => false)) await accept.click({ timeout: 3_000 }).catch(() => {});
}

/** Whether the page is blocked by a captcha or wants an account (password field) before applying. */
export async function blocker(page: Page): Promise<"captcha" | "account" | null> {
  if (await visibleCaptcha(page)) return "captcha";
  // A sign-in page (SSO, OAuth): applying there needs an account with that site.
  if (/openid-connect\/auth|\/oauth2?\/authorize|\/(login|signin|sign-in|sign_in|iniciar-sesion|ingresar)\b|\/\/(sso|login|auth|accounts)\./i.test(page.url())) return "account";
  if (await page.locator("input[type=password]").first().isVisible().catch(() => false)) return "account";
  return null;
}
