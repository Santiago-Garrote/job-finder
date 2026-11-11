/** Labels and badge tones for application statuses, shared by the job and application pages. */
export const APPLICATION_STATUS: Record<string, { label: string; tone: "success" | "warning" | "destructive" | "muted" }> = {
  queued: { label: "Queued", tone: "muted" },
  in_progress: { label: "Applying…", tone: "muted" },
  submitted: { label: "Sent", tone: "success" },
  dry_run: { label: "Dry run", tone: "muted" },
  needs_attention: { label: "Needs you", tone: "warning" },
  /** On the company's site, and it couldn't be done automatically (needs an account, link not found). */
  external: { label: "Apply yourself", tone: "warning" },
  failed: { label: "Failed", tone: "destructive" },
  cancelled: { label: "Cancelled", tone: "muted" },
};

export const TONE_CLASS = {
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  destructive: "bg-destructive/15 text-destructive",
  muted: "bg-muted text-muted-foreground",
} as const;

/** What happened after applying, in the order a process usually goes. */
export const EVENT_TYPE: Record<string, { label: string; tone: keyof typeof TONE_CLASS }> = {
  received: { label: "Received", tone: "muted" },
  viewed: { label: "Viewed", tone: "muted" },
  response: { label: "Replied", tone: "success" },
  assessment: { label: "Assessment", tone: "warning" },
  interview: { label: "Interview", tone: "success" },
  offer: { label: "Offer", tone: "success" },
  rejected: { label: "Rejected", tone: "destructive" },
  ghosted: { label: "No reply", tone: "muted" },
  withdrawn: { label: "Withdrawn", tone: "muted" },
  note: { label: "Note", tone: "muted" },
};
