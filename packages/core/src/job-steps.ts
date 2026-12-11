/**
 * The job search seen as a campaign (see DESIGN-outreach.md): which step an application
 * is at, from its status and the latest thing that happened after applying. Jobs not
 * applied to yet are "find"; this is for applications.
 */
export type JobStep = "send" | "waiting" | "talking" | "closed";

/** Outcomes: nothing more will happen. */
const CLOSED_EVENTS = new Set(["offer", "rejected", "ghosted", "withdrawn"]);
/** A person answered and it's still open. */
const TALKING_EVENTS = new Set(["response", "assessment", "interview"]);

/**
 * - not sent yet (queued, being sent, dry run, stopped for you, failed and retrying) → send
 * - sent: an outcome → closed; a person answered → talking; otherwise → waiting
 * - cancelled (never sent: the posting closed, already applied, not eligible) → closed
 */
export function jobStep(status: string, latestEvent: string | null): JobStep {
  if (status === "cancelled") return "closed";
  if (status !== "submitted") return "send";
  if (latestEvent && CLOSED_EVENTS.has(latestEvent)) return "closed";
  if (latestEvent && TALKING_EVENTS.has(latestEvent)) return "talking";
  return "waiting";
}

/** When a sent application with no reply counts as ghosted (the worker's markGhosted: 30 days). */
export const GHOST_DAYS = 30;
