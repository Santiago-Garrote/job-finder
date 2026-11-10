import path from "node:path";
import type { FormAnswer } from "@jf/db";
import type { Locator, Page } from "playwright";
import type { FieldKind, FormField, Resolution } from "./answer.ts";
import { hasLinkedInSession } from "./browser.ts";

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
  | { status: "external" }
  /** A person has to look: unknown required question, captcha, unexpected page. */
  | { status: "needs_attention"; reason: string; questions?: UnansweredQuestion[] }
  /** The saved login no longer works. */
  | { status: "logged_out" }
  /** LinkedIn showed a security checkpoint or captcha; stop all applying. */
  | { status: "blocked"; reason: string };

export interface EasyApplyResult {
  outcome: EasyApplyOutcome;
  answers: FormAnswer[];
  /** File names inside the application's directory. */
  screenshots: string[];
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
}

export type EasyApplyOptions = OpenOptions & FillOptions;

/** The job page after the check: either a final result, or ready to be filled in. */
export type OpenedJob = { done: EasyApplyResult } | { done: null; fill: (opts: FillOptions) => Promise<EasyApplyResult> };

const RE = {
  easyApply: /easy apply|solicitud sencilla/i,
  submit: /submit application|enviar solicitud/i,
  review: /^review|revisar/i,
  next: /^(next|continue)|continue to next step|siguiente|continuar/i,
  sent: /application (was )?sent|applied|solicitud enviada|se ha enviado/i,
  alreadyApplied: /^applied\b|solicitado|application submitted|see application|ver solicitud/i,
  closed: /no longer accepting applications|ya no se aceptan solicitudes/i,
  dismiss: /dismiss|close|cerrar/i,
  discard: /^discard|descartar/i,
  done: /^done|^listo/i,
  follow: /follow|seguir/i,
  resume: /resume|résumé|\bcv\b|curr[ií]cul|hoja de vida/i,
};

/** Human-ish pause between actions, scaled by `pace` (set per run). */
let pace = 1;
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
  // Functions passed to page.evaluate run inside the page. When this file is run by tsx
  // (the worker), esbuild wraps named functions in __name(...), which the page doesn't
  // have; define a no-op one there. A string, so it isn't transformed itself.
  await page.context().addInitScript({ content: "globalThis.__name ??= (fn) => fn;" });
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

  const seen = new Map<string, number>();
  for (let step = 1; step <= 15; step++) {
    await pause(page);
    const fields = await readFields(dialog);
    const signature = fields.map((f) => f.label).join("|") + (await dialog.locator("h3, h2").first().innerText().catch(() => ""));
    seen.set(signature, (seen.get(signature) ?? 0) + 1);
    if ((seen.get(signature) ?? 0) > 2) {
      await shot(`step-${step}-stuck`, dialog);
      return await bail(page, dialog, result({ status: "needs_attention", reason: "The form didn't move on to the next step" }));
    }

    // CV upload: replace whatever resume LinkedIn has on file with the tailored one.
    // Uploads: the tailored CV goes only where a CV is asked for. Any other required
    // file (transcripts, certificates, a cover letter) is something only you can provide.
    for (const f of fields.filter((x) => x.kind === "file")) {
      if (RE.resume.test(f.label) || !f.label) {
        opts.log("Uploading your tailored CV");
        await dialog.locator(`[data-jf-key="${f.key}"]`).setInputFiles(opts.cvPath);
        answers.push({ question: f.label || "Resume", answer: path.basename(opts.cvPath), source: "cv" });
        await pause(page);
      } else if (f.required) {
        await shot(`step-${step}-file`, dialog);
        return await bail(page, dialog, result({ status: "needs_attention", reason: `The form asks you to upload a file: ${f.label}. Apply to this one yourself.` }));
      }
    }

    const toFill = fields.filter((f) => f.kind !== "file" && !RE.follow.test(f.label));
    if (toFill.length) {
      opts.log(`Step ${step}: ${toFill.length} field${toFill.length === 1 ? "" : "s"}`);
      const resolved = await opts.answer(toFill);
      const missing = resolved.filter((r) => r.value === null && toFill.find((f) => f.key === r.key)?.required);
      if (missing.length) {
        const questions = missing.map((m) => {
          const f = toFill.find((x) => x.key === m.key)!;
          return { question: f.label, kind: f.kind, options: f.options };
        });
        await shot(`step-${step}-unanswered`, dialog);
        return await bail(
          page,
          dialog,
          result({
            status: "needs_attention",
            reason: `No truthful answer in your profile for: ${questions.map((q) => q.question).join("; ")}`,
            questions,
          }),
        );
      }
      for (const r of resolved) {
        const f = toFill.find((x) => x.key === r.key)!;
        if (r.value === null) continue;
        if (r.source !== "prefilled") await fill(dialog, f, r.value);
        // Unlabelled pre-filled controls (e.g. LinkedIn's saved-resume choice) mean nothing in the review.
        if (f.label) answers.push({ question: f.label, answer: r.value, source: r.source, basis: "basis" in r ? r.basis : undefined });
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
        return await bail(page, dialog, result({ status: "dry_run" }));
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
      return await bail(page, dialog, result({ status: "needs_attention", reason: "Couldn't find the Next / Review button" }));
    }
    await next.click();
    await pause(page);

    const errors = await dialog.locator(".artdeco-inline-feedback--error, [role=alert]").allInnerTexts().catch(() => []);
    const shown = errors.map((e) => e.trim()).filter(Boolean);
    if (shown.length && (await next.isVisible().catch(() => false))) {
      await shot(`step-${step}-errors`, dialog);
      return await bail(page, dialog, result({ status: "needs_attention", reason: `LinkedIn rejected an answer: ${[...new Set(shown)].join("; ")}` }));
    }
  }
  return await bail(page, dialog, result({ status: "needs_attention", reason: "Too many steps" }));
}

/** Close the dialog and discard the draft, so nothing half-filled is left behind. */
async function bail(page: Page, dialog: Locator, r: EasyApplyResult): Promise<EasyApplyResult> {
  await dialog.getByRole("button", { name: RE.dismiss }).first().click().catch(() => {});
  await page.waitForTimeout(800 * pace);
  await page.getByRole("button", { name: RE.discard }).first().click({ timeout: 3000 }).catch(() => {});
  return r;
}

/**
 * Read the visible fields of the current step. Each element gets a data-jf-key so it
 * can be found again for filling; radio and checkbox groups become one field.
 */
async function readFields(dialog: Locator): Promise<FormField[]> {
  return dialog.evaluate((root) => {
    // Keys from an earlier step would collide with this step's.
    for (const el of Array.from(root.querySelectorAll("[data-jf-key]"))) el.removeAttribute("data-jf-key");
    const visible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    // LinkedIn repeats label text for screen readers ("Phone\nPhone"); keep one copy.
    const clean = (s: string | null | undefined) => {
      const lines = (s ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
      return [...new Set(lines)].join(" ").replace(/\s*\*\s*$/, "").trim();
    };
    const labelOf = (el: HTMLElement) =>
      clean((el as HTMLInputElement).labels?.[0]?.innerText) || clean(el.getAttribute("aria-label")) || clean(el.getAttribute("placeholder"));
    const isRequired = (el: HTMLElement, label: string) =>
      (el as HTMLInputElement).required || el.getAttribute("aria-required") === "true" || /\*\s*$/.test(label);

    const fields: {
      key: string;
      label: string;
      kind: string;
      required: boolean;
      options: string[];
      value: string;
    }[] = [];
    let n = 0;
    const groups = new Set<string>();

    for (const el of Array.from(root.querySelectorAll<HTMLElement>("input, select, textarea"))) {
      const input = el as HTMLInputElement;
      const type = (input.type || el.tagName).toLowerCase();
      if (["hidden", "submit", "button", "search"].includes(type)) continue;

      if (type === "radio" || type === "checkbox") {
        const fieldset = el.closest("fieldset");
        const groupKey = fieldset ? `fs-${Array.from(root.querySelectorAll("fieldset")).indexOf(fieldset)}` : null;
        if (groupKey) {
          if (groups.has(groupKey) || !visible(fieldset!)) continue;
          groups.add(groupKey);
          const inputs = Array.from(fieldset!.querySelectorAll<HTMLInputElement>(`input[type=${type}]`));
          const legend = fieldset!.querySelector("legend")?.innerText ?? "";
          const key = `jf-${n++}`;
          fieldset!.setAttribute("data-jf-key", key);
          fields.push({
            key,
            label: clean(legend),
            kind: type,
            required: inputs.some((i) => i.required) || fieldset!.getAttribute("aria-required") === "true" || /\*/.test(legend),
            options: inputs.map((i) => clean(i.labels?.[0]?.innerText) || i.value),
            value: inputs.filter((i) => i.checked).map((i) => clean(i.labels?.[0]?.innerText) || i.value).join(", "),
          });
          continue;
        }
        if (type === "radio" || !visible(el.parentElement ?? el)) continue;
        // A lone checkbox ("I agree…", "Follow company").
        const key = `jf-${n++}`;
        el.setAttribute("data-jf-key", key);
        const label = labelOf(el);
        fields.push({ key, label, kind: "checkbox", required: isRequired(el, label), options: ["Yes", "No"], value: input.checked ? "Yes" : "" });
        continue;
      }

      // File inputs are usually visually hidden behind an "Upload" button; judge them by their container.
      if (!visible(type === "file" ? (el.parentElement ?? el) : el)) continue;
      const key = `jf-${n++}`;
      el.setAttribute("data-jf-key", key);
      const rawLabel = (el as HTMLInputElement).labels?.[0]?.innerText ?? "";
      const label = labelOf(el);
      if (el.tagName === "SELECT") {
        const select = el as HTMLSelectElement;
        const options = Array.from(select.options)
          .filter(
            (o) =>
              o.value &&
              !/^(select an option|selecciona una opcion|seleccionar|choose)/i.test(
                o.text.trim().normalize("NFD").replace(/[̀-ͯ]/g, ""),
              ),
          )
          .map((o) => o.text.trim());
        const chosen = select.selectedOptions[0];
        const value = chosen && chosen.value && options.includes(chosen.text.trim()) ? chosen.text.trim() : "";
        fields.push({ key, label, kind: "select", required: isRequired(el, rawLabel), options, value });
        continue;
      }
      const kind = type === "file" ? "file" : el.tagName === "TEXTAREA" ? "textarea" : el.getAttribute("role") === "combobox" ? "typeahead" : type === "number" || /numeric/.test(el.id) ? "number" : "text";
      fields.push({ key, label, kind, required: isRequired(el, rawLabel), options: [], value: (input.value ?? "").trim() });
    }
    return fields;
  }) as Promise<FormField[]>;
}

async function fill(dialog: Locator, f: FormField, value: string) {
  const el = dialog.locator(`[data-jf-key="${f.key}"]`);
  switch (f.kind as FieldKind) {
    case "select":
      await el.selectOption({ label: value });
      break;
    case "radio":
    case "checkbox": {
      if (await el.evaluate((n) => n.tagName === "FIELDSET")) {
        for (const opt of value.split(", ")) await el.getByLabel(opt, { exact: true }).check({ force: true });
      } else if (/^(yes|si)$/i.test(value)) {
        await el.check({ force: true });
      }
      break;
    }
    case "typeahead": {
      await el.fill(value);
      // LinkedIn's location fields only accept a value picked from the suggestions.
      // Suggestions only: <option> elements of selects have the "option" role too.
      const option = dialog.page().locator("[role=listbox] [role=option]").first();
      if (await option.waitFor({ timeout: 4000 }).then(() => true).catch(() => false)) await option.click();
      break;
    }
    default:
      await el.fill(value);
  }
  await dialog.page().waitForTimeout(pace * (200 + Math.random() * 400));
}
