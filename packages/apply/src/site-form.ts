import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { FormAnswer } from "@jf/db";
import type { Locator, Page } from "playwright";
import type { FormField, Resolution } from "./answer.ts";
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
  captcha: /iframe[^>]+(recaptcha|hcaptcha|captcha|turnstile)|class="[^"]*(g-recaptcha|h-captcha|cf-turnstile)/i,
};

export const body = (page: Page) => page.locator("body");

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

/** Fields worth answering: labelled, not uploads, not "follow us" / newsletter / cookie toggles. */
const answerable = (f: FormField) =>
  f.kind !== "file" && !!f.label && !RE.follow.test(f.label) && !/newsletter|marketing|cookie|bolet[ií]n/i.test(f.label);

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
  // Still on the form with "required" messages: those are questions to answer.
  if ((await errorQuestions(body(run.page))).length) return await flagged(run, "The site rejected an answer");
  await shot(run, "after-submit");
  return { status: "needs_attention", reason: "Submitted, but the site didn't confirm it. Check the company's page or your email." };
}

/** Dismiss a cookie banner if there is one (the accept button; it never blocks a run). */
export async function dismissCookies(page: Page) {
  const accept = page.getByRole("button", { name: SITE.cookies }).first();
  if (await accept.isVisible().catch(() => false)) await accept.click({ timeout: 3_000 }).catch(() => {});
}

/** Whether the page is blocked by a captcha or wants an account (password field) before applying. */
export async function blocker(page: Page): Promise<"captcha" | "account" | null> {
  const html = await page.content().catch(() => "");
  if (SITE.captcha.test(html)) return "captcha";
  if (await page.locator("input[type=password]").first().isVisible().catch(() => false)) return "account";
  return null;
}
