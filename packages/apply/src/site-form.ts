import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { FormAnswer } from "@jf/db";
import type { Locator, Page } from "playwright";
import type { FormField, Resolution } from "./answer.ts";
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
}

/** What ends a run: sent, stopped before sending (dry run), or a person has to look. */
export type SiteOutcome = Extract<EasyApplyOutcome, { status: "submitted" | "dry_run" | "needs_attention" | "external" }>;

// Validation and confirmation texts on company sites, English and Spanish.
export const SITE = {
  sent: /thank you for (applying|your (application|interest))|thanks for applying|application (has been |was )?(received|submitted|sent)|we('ve| have) received your application|gracias por (postularte|tu postulaci[oó]n|aplicar|tu inter[eé]s)|(postulaci[oó]n|solicitud) (fue )?(enviada|recibida)|recibimos tu (postulaci[oó]n|solicitud)/i,
  cookies: /^(accept( all)?( cookies)?|allow( all)?( cookies)?|i agree|agree|got it|ok|aceptar( todo| todas)?( las cookies)?|acepto|entendido|de acuerdo|permitir( todas)?)$/i,
  openForm: /^(apply( now| here| for this (job|position|role))?|i'?m interested|postular(me|se)?( ahora)?|aplicar( ahora)?( a (este|esta) (empleo|puesto|oferta|b[uú]squeda))?|quiero postularme|solicitar( empleo)?)$/i,
  next: /^(next|continue|save (and|&) continue|siguiente|continuar|guardar y continuar)\b/i,
  submit: /^(submit( (your )?application)?|send( application)?|apply|complete application|enviar( (mi |la )?(postulaci[oó]n|solicitud))?|postular(me|se)?|finalizar( postulaci[oó]n)?)$/i,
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
  await button.click();
  await settle(run);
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

export async function shot(run: SiteRun, name: string, target?: Locator) {
  const file = `${String(run.screenshots.length + 1).padStart(2, "0")}-site-${name}.png`;
  try {
    await (target ?? run.page).screenshot({ path: path.join(run.dir, file), fullPage: !target });
    run.screenshots.push(file);
  } catch {
    // A failed screenshot shouldn't fail the application.
  }
}

/** The page's markup at this step, for diagnosing what wasn't recognised. */
export async function snapshot(run: SiteRun, name: string) {
  await writeFile(path.join(run.dir, `site-step-${run.step}-${name}.html`), await run.page.content().catch(() => "")).catch(() => {});
}

/** The questions a page flags after a submit/next ("required", "obligatorio"), as a needs-attention outcome. */
export async function flagged(run: SiteRun, fallback: string): Promise<SiteOutcome> {
  const qs = await errorQuestions(body(run.page));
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
export const NOT_APPLICATION = /search|buscar|newsletter|bolet[ií]n|marketing|cookie|suscrib|subscribe|sin dominio|without (the )?domain|employee|empleado|ya trabajas/i;

/** Fields worth answering: labelled, not uploads, not "follow us" / newsletter / employee-login fields. */
const answerable = (f: FormField) => f.kind !== "file" && !!f.label && !RE.follow.test(f.label) && !NOT_APPLICATION.test(f.label);

const LOADING = /^(cargando|loading)\b.*(formulario|form|solicitud|application)/i;

/** A form the site is still loading ("Cargando formulario de solicitud"): wait for it, up to 15 s. */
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
export async function fillPage(run: SiteRun): Promise<{ filled: number } | SiteOutcome> {
  const root = body(run.page);
  const fields = await readFields(root);
  await snapshot(run, "form");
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
  const missing = resolved.filter((r) => r.value === null && toFill.find((f) => f.key === r.key)?.required);
  if (missing.length) {
    const questions = missing.map((m) => {
      const f = toFill.find((x) => x.key === m.key)!;
      return { question: f.label, kind: f.kind, options: f.options };
    });
    await shot(run, `step-${run.step}-unanswered`);
    return { status: "needs_attention", reason: `No truthful answer in your profile for: ${questions.map((q) => q.question).join("; ")}`, questions };
  }
  for (const r of resolved) {
    const f = toFill.find((x) => x.key === r.key)!;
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
  return { filled };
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
  await button.click();
  const confirmation = expect ?? SITE.sent;
  const sent = await run.page
    .getByText(confirmation)
    .first()
    .waitFor({ timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  if (sent) {
    await shot(run, "sent");
    return { status: "submitted" };
  }
  // A captcha that only appears on submit (Ashby): it wasn't sent, and solving it is yours.
  if (await visibleCaptcha(run.page)) {
    await shot(run, "captcha-on-submit");
    return { status: "needs_attention", reason: `The site showed a captcha when submitting, so it wasn't sent; apply yourself at ${run.page.url()}` };
  }
  // Still on the form with "required" messages: those are questions to answer.
  if ((await errorQuestions(body(run.page))).length) return await flagged(run, "The site rejected an answer");
  await shot(run, "after-submit");
  return { status: "needs_attention", reason: "Submitted, but the site didn't confirm it. Check the company's page or your email." };
}

/**
 * A captcha you'd have to solve: a visible reCAPTCHA checkbox or challenge, hCaptcha or
 * Turnstile. Invisible reCAPTCHA (Greenhouse puts one on every form, shown only as a
 * corner badge) scores the visit in the background and asks nothing, so it doesn't count.
 */
async function visibleCaptcha(page: Page): Promise<boolean> {
  return page
    .evaluate(() =>
      Array.from(document.querySelectorAll("iframe")).some((f) => {
        const src = f.src || "";
        if (!/recaptcha|hcaptcha|turnstile|challenges\.cloudflare/i.test(src + " " + f.title)) return false;
        if (/size=invisible/.test(src) || f.closest(".grecaptcha-badge")) return false;
        const r = f.getBoundingClientRect();
        const style = getComputedStyle(f);
        return r.width > 20 && r.height > 20 && style.visibility !== "hidden" && style.display !== "none";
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
