/** Labels and badge tones for application statuses, shared by the job and application pages. */
export const APPLICATION_STATUS: Record<string, { label: string; tone: "success" | "warning" | "destructive" | "muted" }> = {
  queued: { label: "Queued", tone: "muted" },
  in_progress: { label: "Applying…", tone: "muted" },
  submitted: { label: "Sent", tone: "success" },
  dry_run: { label: "Dry run", tone: "muted" },
  needs_attention: { label: "Needs you", tone: "warning" },
  external: { label: "Company site", tone: "warning" },
  failed: { label: "Failed", tone: "destructive" },
  cancelled: { label: "Cancelled", tone: "muted" },
};

export const TONE_CLASS = {
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  destructive: "bg-destructive/15 text-destructive",
  muted: "bg-muted text-muted-foreground",
} as const;
