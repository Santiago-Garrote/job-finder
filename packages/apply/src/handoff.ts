import type { Handoff } from "@jf/db";
import type { EasyApplyOutcome } from "./easy-apply.ts";

/**
 * What a stopped application needs from you, from how it stopped. Null when it doesn't
 * stop on you (sent, dry run, queued again) or isn't about one application (LinkedIn
 * logged out or showing a security check, which the worker reports on its own).
 */
/** The reason given when submit was pressed but the page never confirmed it. */
export const UNCONFIRMED = /^Submitted, but /;

export function handoffFor(outcome: EasyApplyOutcome, job: { url: string; applyUrl: string | null }): Handoff | null {
  if (outcome.status !== "needs_attention" && outcome.status !== "external") return null;
  const note = outcome.reason ?? "";
  // The page it stopped on, when the reason names it; else where the job applies.
  const url = note.match(/https?:\/\/\S+[^\s.,;)]/)?.[0] ?? job.applyUrl ?? job.url;
  const at = new Date().toISOString();
  const make = (kind: Handoff["kind"], where: string | null): Handoff => ({ kind, url: where, note, state: "waiting", at });

  if (outcome.status === "needs_attention" && outcome.questions?.length) return make("questions", null);
  // Pressed submit, no confirmation on the page (easy-apply.ts, site-form.ts): only you or the company's email can tell.
  if (outcome.status === "needs_attention" && UNCONFIRMED.test(note)) return make("confirm", url);
  if (/captcha/i.test(note)) return make("captcha", url);
  if (/account|sign in|log in|iniciar sesi[oó]n/i.test(note)) return make("account", url);
  if (outcome.status === "external") return make("manual", url);
  return make("finish", url);
}
