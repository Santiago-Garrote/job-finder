import type { ProfileInput } from "@jf/core";

/** What "Add from GitHub" changed in the draft, for you to check. */
export interface GithubSummary {
  version: number;
  added: string[];
  updated: string[];
  skills: string[];
  skipped: { what: string; reason: string }[];
}

/** Progress of a long AI run, streamed to the browser as newline-delimited JSON. */
export type RunEvent =
  | { type: "step"; label: string }
  /** A detail line under the current step. */
  | { type: "info"; label: string }
  | { type: "attempt"; task: string; backend: string; label: string; model: string }
  | { type: "attempt_ok"; backend: string; label: string; model: string; latencyMs: number }
  | { type: "attempt_failed"; backend: string; label: string; reason: string; error: string; latencyMs: number }
  | { type: "skipped"; backend: string; label: string; until: number }
  | { type: "done"; redirect?: string; draft?: ProfileInput; github?: GithubSummary }
  | { type: "error"; message: string };

/** What the per-run model picker needs to know about each configured provider. */
export interface LlmChoice {
  id: string;
  label: string;
  kind: string;
  model: string;
}
