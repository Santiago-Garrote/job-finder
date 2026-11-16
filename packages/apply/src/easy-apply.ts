import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { AutomationLevel, FormAnswer } from "@jf/db";
import type { BrowserContext, Locator, Page } from "playwright";
import { bestSuggestion, stopFor, type FieldKind, type FormField, type Resolution } from "./answer.ts";
import { hasLinkedInSession } from "./browser.ts";
import { installPageHelpers, type PageHelpers } from "./page-helpers.ts";

/**
 * LinkedIn Easy Apply, driven through the page like a person would: open the job,
 * press Easy Apply, fill each step of the dialog, and submit (or, on a dry run, stop
 * at the submit button and discard). Labels are matched in English and Spanish.
 * Anything unexpected stops the run with a screenshot rather than guessing.
 */

/** A required question the profile couldn't answer, as the form showed it. */
export interface UnansweredQuestion {
  question: string;
  kind: FieldKind;
  options: string[];
}

export type EasyApplyOutcome =
  | { status: "submitted" | "dry_run" }
  /** Already applied, or the posting is closed. */
  | { status: "cancelled"; reason: string }
  /** No Easy Apply button: applies on the company site. */
  | { status: "external"; reason?: string }
  /** A person has to look: unknown required question, captcha, unexpected page. */
  | {
      status: "needs_attention";
      reason: string;
      questions?: UnansweredQuestion[];
      /** Assisted mode: leave the browser open on the half-filled form for you to finish. */
      keepOpen?: boolean;
    }
  /** The saved login no longer works. */
  | { status: "logged_out" }
  /** LinkedIn showed a security checkpoint or captcha; stop all applying. */
  | { status: "blocked"; reason: string };

export interface EasyApplyResult {
  outcome: EasyApplyOutcome;
  answers: FormAnswer[];
  /** File names inside the application's directory. */
  screenshots: string[];
  /** How far up the bot had to go (company sites; Easy Apply is the standard flow). */
  level?: AutomationLevel;
}

export interface OpenOptions {
  url: string;
  /** Where screenshots go. */
  dir: string;
  log: (message: string) => void;
  /** Multiplies the human-like pauses; 0 in tests. */
  pace?: number;
}

export interface FillOptions {
  cvPath: string;
  dryRun: boolean;
  answer: (fields: FormField[]) => Promise<Resolution[]>;
  /** A saved document for an upload question (transcripts, certificates…), or null. */
  document?: (question: string) => Promise<string | null>;
  /** The one-time code a site emailed after `since` (Oracle's sign-in), or null. */
  code?: (since: Date) => Promise<string | null>;
  /** When the AI navigator is stuck, let it see a screenshot of the page (Settings: seePage). */
  seePage?: boolean;
  /** Handoff: fill it in again and leave the form open where it stops (dry run, so before Submit). */
  prefill?: boolean;
}

export type EasyApplyOptions = OpenOptions & FillOptions;

/** The job page after the check: either a final result, or ready to be filled in. */
export type OpenedJob = { done: EasyApplyResult } | { done: null; fill: (opts: FillOptions) => Promise<EasyApplyResult> };

export const RE = {
  easyApply: /easy apply|solicitud sencilla/i,
  submit: /submit application|enviar solicitud/i,
  review: /^review|revisar/i,
  next: /^(next|continue)|continue to next step|siguiente|continuar/i,
  sent: /application (was )?sent|applied|solicitud enviada|se ha enviado/i,
  alreadyApplied: /^applied\b|solicitado|application submitted|see application|ver solicitud/i,
  closed: /no longer accepting applications|ya no se aceptan solicitudes/i,
  // In Spanish both the dialog's close button and the confirmation say "Descartar".
  dismiss: /dismiss|close|cerrar|descartar/i,
  discard: /^discard|descartar/i,
  done: /^done|^listo/i,
  follow: /follow|seguir/i,
  resume: /resume|résumé|\bcv\b|curr[ií]cul|hoja de vida/i,
  uploadResume: /upload (resume|cv)|cargar curr[ií]culum|subir curr[ií]culum/i,
};

/** Human-ish pause between actions, scaled by `pace` (set per run). */
let pace = 1;
/** Scale the pauses for a run that doesn't go through openJob (company sites). */
export const setPace = (p: number) => {
  pace = p;
};
const pause = (page: Page, min = 600, max = 1600) => page.waitForTimeout(pace * (min + Math.random() * (max - min)));

/** Open the job, then fill the form. */
export async function easyApply(page: Page, opts: EasyApplyOptions): Promise<EasyApplyResult> {
  const opened = await openJob(page, opts);
  return opened.done ?? (await opened.fill(opts));
}

/**
 * Open the job page and check it can be applied to with Easy Apply (logged in, no
 * security check, still open, not applied yet, Easy Apply button present), before
 * anything costly like tailoring the CV happens.
 */
export async function openJob(page: Page, opts: OpenOptions): Promise<OpenedJob> {
  pace = opts.pace ?? 1;
  const answers: FormAnswer[] = [];
  const screenshots: string[] = [];
  const shot = async (name: string, target?: Locator) => {
    const file = `${String(screenshots.length + 1).padStart(2, "0")}-${name}.png`;
    try {
      await (target ?? page).screenshot({ path: path.join(opts.dir, file) });
      screenshots.push(file);
    } catch {
      // A failed screenshot shouldn't fail the application.
    }
  };
  const result = (outcome: EasyApplyOutcome): EasyApplyResult => ({ outcome, answers, screenshots });
  const stop = (outcome: EasyApplyOutcome): OpenedJob => ({ done: result(outcome) });

  if (!(await hasLinkedInSession(page.context()))) return stop({ status: "logged_out" });
  await installHelpers(page.context());
  opts.log("Opening the job on LinkedIn");
  await page.goto(opts.url, { waitUntil: "domcontentloaded" });
  await pause(page, 1500, 3000);

  const url = page.url();
  if (/\/(login|authwall|uas\/login|signup)/.test(url)) return stop({ status: "logged_out" });
  if (/\/checkpoint\//.test(url) || (await page.locator("iframe[src*='captcha'], #captcha-internal").count())) {
    await shot("checkpoint");
    return stop({ status: "blocked", reason: "LinkedIn showed a security check" });
  }

  const body = await page.locator("main").innerText().catch(() => "");
  if (RE.closed.test(body)) return stop({ status: "cancelled", reason: "The posting no longer accepts applications" });

  const button = page.getByRole("button", { name: RE.easyApply }).first();
  if (!(await button.isVisible().catch(() => false))) {
    if (await page.getByRole("button", { name: RE.alreadyApplied }).or(page.getByText(RE.alreadyApplied)).first().isVisible().catch(() => false)) {
      return stop({ status: "cancelled", reason: "Already applied on LinkedIn" });
    }
    await shot("no-easy-apply");
    return stop({ status: "external" });
  }

  opts.log("Easy Apply is available");
  return { done: null, fill: (fill) => fillForm(page, button, { ...opts, ...fill }, { answers, shot, result }) };
}

interface Recorder {
  answers: FormAnswer[];
  shot: (name: string, target?: Locator) => Promise<void>;
  result: (outcome: EasyApplyOutcome) => EasyApplyResult;
}

/** Press Easy Apply and go through the form's steps. */
async function fillForm(page: Page, button: Locator, opts: EasyApplyOptions, rec: Recorder): Promise<EasyApplyResult> {
  const { answers, shot, result } = rec;
  opts.log("Pressing Easy Apply");
  await button.click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: new RegExp(`${RE.next.source}|${RE.review.source}|${RE.submit.source}`, "i") }) }).first();
  try {
    await dialog.waitFor({ timeout: 15_000 });
  } catch {
    await shot("no-dialog");
    return result({ status: "needs_attention", reason: "The Easy Apply form didn't open" });
  }

  // One entry per question: a step that's read again shouldn't list its answers twice.
  const record = (a: FormAnswer) => {
    const i = answers.findIndex((x) => x.question === a.question);
    if (i === -1) answers.push(a);
    else if (answers[i]!.source === "prefilled") answers[i] = a;
  };
  /** Questions LinkedIn flags as missing, as a needs-attention result. Uploads can't be answered in the app. */
  const flagged = async (step: number, fallback: string) => {
    const qs = await errorQuestions(dialog);
    await shot(`step-${step}-errors`, dialog);
    if (!qs.length) return result({ status: "needs_attention", reason: fallback });
    const files = qs.filter((q) => q.kind === "file");
    const answers = qs.filter((q) => q.kind !== "file");
    const parts = [
      answers.length && `LinkedIn says these need an answer: ${answers.map((q) => q.question).join("; ")}`,
      files.length && `It asks you to upload: ${files.map((q) => q.question).join("; ")}`,
    ].filter(Boolean);
    return result({ status: "needs_attention", reason: parts.join(". "), questions: qs });
  };

  let cvUploaded = false;
  /** Upload questions already given a file, so a step read again doesn't attach it twice. */
  const uploaded = new Set<string>();
  const seen = new Map<string, number>();
  for (let step = 1; step <= 15; step++) {
    await pause(page);
    const fields = await readFields(dialog);
    const heading = await dialog.locator("h3, h2").first().innerText().catch(() => "");
    // The form's markup, for diagnosing fields that weren't recognised.
    await writeFile(path.join(opts.dir, `form-step-${step}.html`), await dialog.innerHTML().catch(() => "")).catch(() => {});
    // What the step shows, not just its fields: review pages and steps of read-only cards
    // have no fields and no heading, yet are different steps.
    const shown = (await dialog.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 4000);
    const signature = fields.map((f) => f.label).join("|") + heading + shown;
    seen.set(signature, (seen.get(signature) ?? 0) + 1);
    if ((seen.get(signature) ?? 0) > 2) {
      return await bail(page, dialog, opts, await flagged(step, "The form didn't move on to the next step"));
    }

    // LinkedIn's current resume step has no file input: an "Upload resume" button opens a
    // file picker, and each uploaded file becomes a selectable card. Upload the tailored CV
    // and make sure its card is the one selected; never go on with an older CV.
    // Real <button>s only: a file input also has the "button" role.
    const uploadButton = dialog.locator('button[data-view-name="upload-document-unify"]').or(dialog.locator("button").filter({ hasText: RE.uploadResume })).first();
    if (!cvUploaded && (await uploadButton.isVisible().catch(() => false))) {
      opts.log("Uploading your tailored CV");
      const name = path.basename(opts.cvPath);
      try {
        const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
        await uploadButton.click();
        await (await chooser).setFiles(opts.cvPath);
        // The new file's card, by accessible role and name: LinkedIn has used both a
        // role="radio" wrapper and a bare radio input labelled with the file name.
        const card = dialog
          .getByRole("radio", { name, exact: true })
          .or(dialog.locator("[role=radio]").filter({ hasText: name }))
          .first();
        // Attached, not visible: the radio input itself is visually hidden.
        await card.waitFor({ state: "attached", timeout: 30_000 });
        if (!(await card.isChecked())) await card.check({ force: true });
      } catch {
        await shot(`step-${step}-cv-upload`, dialog);
        return await bail(page, dialog, opts, result({ status: "needs_attention", reason: "Couldn't upload the tailored CV, so it stopped rather than send an older one." }));
      }
      cvUploaded = true;
      record({ question: "Resume", answer: name, source: "cv" });
      await pause(page);
    }

    // Other uploads (file inputs, or buttons that open a picker): the tailored CV goes only
    // where a CV is asked for. Anything else (transcripts, certificates) uses a document you
    // saved for that question; a required one you haven't saved stops the application and
    // is asked under Form answers, where you upload it once.
    for (const f of fields.filter((x) => x.kind === "file")) {
      const isResume = RE.resume.test(f.label) || (!f.label && RE.resume.test(heading));
      if ((isResume && cvUploaded) || uploaded.has(f.label)) continue;
      const doc = isResume ? { path: opts.cvPath, source: "cv" as const } : await opts.document?.(f.label).then((p) => p && { path: p, source: "screening" as const });
      if (doc) {
        opts.log(isResume ? "Uploading your tailored CV" : `Uploading ${path.basename(doc.path)}`);
        await uploadTo(dialog.locator(`[data-jf-key="${f.key}"]`), doc.path);
        record({ question: f.label || "Resume", answer: path.basename(doc.path), source: doc.source });
        if (isResume) cvUploaded = true;
        uploaded.add(f.label);
        await pause(page);
      } else if (f.required) {
        await shot(`step-${step}-file`, dialog);
        return await bail(
          page,
          dialog,
          opts,
          result({
            status: "needs_attention",
            reason: `It asks you to upload: ${f.label}. Upload it once under Profile → Form answers and it'll be used here and in later applications.`,
            questions: [{ question: f.label, kind: "file", options: [] }],
          }),
        );
      }
    }

    // Not questions: uploads, "follow company", unlabelled controls, and LinkedIn's saved-resume cards.
    const toFill = fields.filter(
      (f) => f.kind !== "file" && f.label && !RE.follow.test(f.label) && !(f.options.length && f.options.every((o) => /\.(pdf|docx?|rtf|txt)\b/i.test(o))),
    );
    if (toFill.length) {
      opts.log(`Step ${step}: ${toFill.length} field${toFill.length === 1 ? "" : "s"}`);
      const resolved = await opts.answer(toFill);
      const stop = stopFor(toFill, resolved);
      if (stop) {
        await shot(`step-${step}-unanswered`, dialog);
        return await bail(page, dialog, opts, result({ status: "needs_attention", ...stop }));
      }
      for (const r of resolved) {
        const f = toFill.find((x) => x.key === r.key)!;
        if (r.value === null) continue;
        // Re-read before each field and find it by question: a click can make LinkedIn
        // re-render (even remount) parts of the form, dropping marks and changing ids.
        const target = (await readFields(dialog)).find((x) => x.label === f.label && x.kind === f.kind) ?? f;
        let filled: string;
        try {
          filled = await fill(dialog, target, r.value);
        } catch (e) {
          if (!(e instanceof OptionError)) throw e;
          await shot(`step-${step}-choice`, dialog);
          await writeFile(path.join(opts.dir, `form-step-${step}-choice.html`), await dialog.innerHTML().catch(() => "")).catch(() => {});
          return await bail(page, dialog, opts, result({ status: "needs_attention", reason: e.message }));
        }
        // Unlabelled controls (e.g. LinkedIn's saved-resume choice) mean nothing in the review.
        if (f.label) record({ question: f.label, answer: filled, source: r.source, basis: "basis" in r ? r.basis : undefined });
      }
    }

    // Don't follow the company as a side effect of applying.
    for (const cb of await dialog.getByRole("checkbox", { name: RE.follow }).all()) {
      if (await cb.isChecked().catch(() => false)) await cb.uncheck({ force: true }).catch(() => {});
    }

    const submit = dialog.getByRole("button", { name: RE.submit });
    if (await submit.isVisible().catch(() => false)) {
      await shot("review", dialog);
      if (opts.dryRun) {
        opts.log("Dry run: everything is filled in; not submitting");
        return await bail(page, dialog, opts, result({ status: "dry_run" }));
      }
      opts.log("Submitting");
      await submit.click();
      const sent = await page
        .getByText(RE.sent)
        .first()
        .waitFor({ timeout: 20_000 })
        .then(() => true)
        .catch(() => false);
      await shot(sent ? "sent" : "after-submit");
      await page.getByRole("button", { name: RE.done }).or(page.getByRole("button", { name: RE.dismiss })).first().click().catch(() => {});
      return result(sent ? { status: "submitted" } : { status: "needs_attention", reason: "Submitted, but LinkedIn didn't confirm it. Check the posting." });
    }

    const next = dialog.getByRole("button", { name: RE.review }).or(dialog.getByRole("button", { name: RE.next })).first();
    if (!(await next.isVisible().catch(() => false))) {
      await shot(`step-${step}-no-button`, dialog);
      return await bail(page, dialog, opts, result({ status: "needs_attention", reason: "Couldn't find the Next / Review button" }));
    }
    await next.click();
    await pause(page);

    // Still on the same step with "required" / "invalid" messages: an amount written with
    // words ("1500 USD") where LinkedIn wants a number is tried once as the bare number;
    // otherwise report those questions.
    let errors = await errorQuestions(dialog);
    if (errors.length && (await next.isVisible().catch(() => false)) && (await numbersOnly(dialog, errors, record))) {
      opts.log("LinkedIn wanted plain numbers; trying again");
      await next.click();
      await pause(page);
      errors = await errorQuestions(dialog);
    }
    if (errors.length && (await next.isVisible().catch(() => false))) {
      return await bail(page, dialog, opts, await flagged(step, "LinkedIn rejected an answer"));
    }
  }
  return await bail(page, dialog, opts, result({ status: "needs_attention", reason: "Too many steps" }));
}

/**
 * Text answers LinkedIn rejected that hold an amount among words ("1500 USD", "2.000.000 ARS"):
 * refilled with the number alone. False when there was none to change.
 */
async function numbersOnly(dialog: Locator, errors: UnansweredQuestion[], record: (a: FormAnswer) => void): Promise<boolean> {
  const asked = new Set(errors.filter((q) => q.kind === "text").map((q) => q.question));
  let changed = false;
  for (const f of await readFields(dialog)) {
    if (!asked.has(f.label) || !["text", "number"].includes(f.kind)) continue;
    const digits = asNumber(f.value, f.label);
    if (!digits || digits === f.value) continue;
    await fill(dialog, f, digits);
    record({ question: f.label, answer: digits, source: "ai", basis: `LinkedIn wanted a number; was "${f.value}"` });
    changed = true;
  }
  return changed;
}

const UNIT_DAYS: [RegExp, number][] = [
  [/\b(days?|d[ií]as?|jours?)\b/i, 1],
  [/\b(weeks?|semanas?|semaines?)\b/i, 7],
  [/\b(months?|mes(es)?|mois)\b/i, 30],
];
const daysIn = (text: string) => UNIT_DAYS.find(([re]) => re.test(text))?.[1] ?? null;

/**
 * An answer as the plain number a field wants: the amount among its words ("1500 USD" is
 * 1500; thousands separators out, "1.500" is 1500), converted when it's a duration and the
 * question names its unit ("1 week" for a notice period "in days" is 7). Null without one.
 */
export function asNumber(value: string, label: string): string | null {
  const amount = value.match(/\d[\d.,]*/)?.[0];
  if (!amount) return null;
  const digits = /[.,]\d{1,2}$/.test(amount) ? amount.replace(/[.,](?=\d{3}\b)/g, "").replace(",", ".") : amount.replace(/[.,]/g, "");
  const from = daysIn(value);
  const to = daysIn(label);
  if (!from || !to || from === to) return digits;
  return String(Math.round((Number(digits) * from) / to));
}

/** Close the dialog and discard the draft, so nothing half-filled is left behind; a handoff's refill leaves it open for you. */
async function bail(page: Page, dialog: Locator, opts: { prefill?: boolean }, r: EasyApplyResult): Promise<EasyApplyResult> {
  if (opts.prefill) return r;
  await dialog.getByRole("button", { name: RE.dismiss }).first().click().catch(() => {});
  await page.waitForTimeout(800 * pace);
  // The "discard this application?" confirmation.
  const confirm = page.getByRole("alertdialog").getByRole("button", { name: RE.discard });
  await confirm.or(page.getByRole("button", { name: RE.discard }).last()).first().click({ timeout: 3000 }).catch(() => {});
  return r;
}

/**
 * The visible fields of the current step. Each gets a data-jf-key so it can be found
 * again for filling; radio and checkbox groups become one field. See page-helpers.ts.
 */
export function readFields(dialog: Locator): Promise<FormField[]> {
  return dialog.evaluate((root) => (globalThis as unknown as { __jf: PageHelpers }).__jf.readFields(root)) as Promise<FormField[]>;
}

/** Questions next to the "required" / "invalid" messages LinkedIn shows after Next. */
export function errorQuestions(dialog: Locator): Promise<UnansweredQuestion[]> {
  return dialog
    .evaluate((root) => (globalThis as unknown as { __jf: PageHelpers }).__jf.errorQuestions(root))
    .catch(() => []) as Promise<UnansweredQuestion[]>;
}

/** Fill one field; returns what ended up in it (a typeahead may pick a more precise suggestion). */
export async function fill(dialog: Locator, f: FormField, value: string): Promise<string> {
  let picked: string | null = null;
  const el = dialog.locator(`[data-jf-key="${f.key}"]`);
  switch (f.kind as FieldKind) {
    case "select":
      await el.selectOption({ label: value });
      break;
    case "radio":
    case "checkbox": {
      // A group (fieldset or plain container): tick the matching options. A lone checkbox: tick it for "yes".
      if (await el.evaluate((n) => n.tagName !== "INPUT")) {
        for (const opt of splitOptions(value, f.options)) {
          await chooseOption(dialog, f, opt);
        }
      } else if (/^(yes|si)$/i.test(value)) {
        // Some sites keep the box where Playwright can't scroll to it; a DOM click still counts.
        await el.check({ force: true }).catch(() => el.evaluate((n: HTMLInputElement) => n.checked || n.click()));
      }
      break;
    }
    case "typeahead": {
      // LinkedIn's location fields want a value picked from their suggestions, which are
      // more precise than what you'd type. Pick the one matching the answer; if the full
      // answer finds none, search with its first part ("Lujan" of "Lujan, Buenos Aires").
      // Suggestions only: <option> elements of selects have the "option" role too.
      const options = dialog.page().locator("[role=listbox] [role=option]");
      for (const query of [...new Set([value, value.split(",")[0]!.trim()])]) {
        await typeInto(el, query);
        if (!(await options.first().waitFor({ timeout: 4000 }).then(() => true).catch(() => false))) continue;
        const texts = (await options.allInnerTexts()).map((t) => t.trim());
        const best = bestSuggestion(texts, value);
        if (best) {
          await options.nth(texts.indexOf(best)).click();
          picked = best;
          break;
        }
      }
      if (!picked) await typeInto(el, value);
      break;
    }
    default:
      await typeInto(el, value);
  }
  await dialog.page().waitForTimeout(pace * (200 + Math.random() * 400));
  return picked ?? value;
}

/**
 * Fill a text box; when the site won't let Playwright fill it (a custom widget that never
 * looks editable to it), click into it and type like a person instead.
 */
async function typeInto(el: Locator, value: string) {
  try {
    await el.fill(value, { timeout: 8_000 });
  } catch {
    await el.click({ force: true, timeout: 5_000 });
    await el.press("ControlOrMeta+a").catch(() => {});
    await el.pressSequentially(value, { delay: 20 });
  }
}


/** Put a file into an upload: a file input directly, or a button through the file picker it opens. */
export async function uploadTo(el: Locator, file: string) {
  if (await el.evaluate((n) => n.tagName === "INPUT")) return el.setInputFiles(file);
  const chooser = el.page().waitForEvent("filechooser", { timeout: 10_000 });
  await el.click();
  await (await chooser).setFiles(file);
}

/**
 * Select one option of a radio/checkbox group, the way a person would, and make sure it
 * took. LinkedIn renders these several ways and re-renders (even remounts, with new ids)
 * when one is clicked, so every attempt and check re-reads the form and finds the group
 * by its question: no stored ids or marks are trusted after a click.
 */
async function chooseOption(dialog: Locator, field: FormField, option: string) {
  const fresh = async () => (await readFields(dialog)).find((x) => x.label === field.label && x.kind === field.kind);
  const isSelected = async () => splitOptions((await fresh())?.value ?? "", field.options).includes(option);
  const attempts: ((group: Locator, input: Locator) => Promise<unknown>)[] = [
    // The visible control: a role="radio" wrapper, or the input's <label> (LinkedIn hides the input).
    async (group, input) => {
      const wrapper = input.locator("xpath=ancestor::*[@role='radio' or @role='checkbox'][1]");
      if (await wrapper.count()) return wrapper.click({ timeout: 3_000 });
      const id = await input.getAttribute("id", { timeout: 2_000 });
      const label = id ? group.locator(`label[for=${JSON.stringify(id)}]`) : null;
      if (label && (await label.isVisible())) return label.click({ timeout: 3_000 });
      return input.click({ force: true, timeout: 3_000 });
    },
    // The option's visible text ("Yes").
    (group) => group.getByText(option, { exact: true }).first().click({ timeout: 3_000 }),
    // A direct click on the input, wherever it is.
    (_group, input) => input.evaluate((n) => (n as HTMLElement).click(), undefined, { timeout: 2_000 }),
  ];
  for (const attempt of attempts) {
    const current = await fresh();
    if (!current) break;
    if (splitOptions(current.value, field.options).includes(option)) return;
    const group = dialog.locator(`[data-jf-key="${current.key}"]`);
    await attempt(group, group.locator(`[data-jf-option=${JSON.stringify(option)}]`).first()).catch(() => {});
    await dialog.page().waitForTimeout(300);
  }
  if (!(await isSelected())) throw new OptionError(`Couldn't select "${option}" for "${field.label}"`);
}

/**
 * The options in a group's value ("A, B" for checkboxes), keeping commas that belong to
 * an option's own text ("I'm fluent: I can lead meetings, participate in…").
 */
export function splitOptions(value: string, options: string[]): string[] {
  if (!value) return [];
  if (options.includes(value)) return [value];
  const out: string[] = [];
  let buf = "";
  for (const part of value.split(", ")) {
    buf = buf ? `${buf}, ${part}` : part;
    if (options.includes(buf)) {
      out.push(buf);
      buf = "";
    }
  }
  return buf ? [...out, ...buf.split(", ")] : out;
}

/** A choice that wouldn't stick; reported as needs-attention with a snapshot, not as a crash. */
export class OptionError extends Error {}

/**
 * Make the field reader available in every page of this browser (pages opened later
 * included). Functions passed to page.evaluate run inside the page; when this file is run
 * by tsx (the worker), esbuild wraps named functions in __name(...), which the page
 * doesn't have, so a no-op one is defined first (as a string, so it isn't transformed).
 */
export async function installHelpers(context: BrowserContext) {
  await context.addInitScript({ content: "globalThis.__name ??= (fn) => fn;" });
  await context.addInitScript(installPageHelpers);
}
