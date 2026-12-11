import type { MessageIssue } from "@jf/db";
import type { TONE_CLASS } from "./application-status";

// Labels for the outreach pages. Plain module (no server code): client components use it too.

type Tone = keyof typeof TONE_CLASS;

export const STAGE: Record<string, { label: string; tone: Tone }> = {
  new: { label: "Not contacted", tone: "muted" },
  contacted: { label: "Contacted", tone: "muted" },
  engaged: { label: "Engaged", tone: "warning" },
  meeting: { label: "Meeting", tone: "success" },
  won: { label: "Won", tone: "success" },
  lost: { label: "Lost", tone: "destructive" },
};

export const STAGES = ["new", "contacted", "engaged", "meeting", "won", "lost"] as const;

export const KIND_LABEL: Record<string, string> = {
  sales: "Selling a product",
  services: "Clients for my services",
  collaborators: "Collaborators",
  job_search: "Job search",
};

export const CHANNEL_LABEL: Record<string, string> = {
  email: "Email",
  linkedin: "LinkedIn",
  form: "Contact form",
  whatsapp: "WhatsApp",
  phone: "Phone",
};

export const MODE_LABEL: Record<string, { label: string; hint: string }> = {
  draft: { label: "Draft for me", hint: "Written for you; you send it yourself and mark it sent." },
  approve: { label: "Ask me", hint: "Written and checked; it goes once you approve it." },
  auto: { label: "Automatic", hint: "Written, checked and sent by itself within the caps, to verified contacts only." },
};

export const MESSAGE_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "warning" },
  approved: { label: "Queued", tone: "muted" },
  sending: { label: "Sending…", tone: "muted" },
  sent: { label: "Sent", tone: "success" },
  dry_run: { label: "Dry run", tone: "muted" },
  failed: { label: "Failed", tone: "destructive" },
  cancelled: { label: "Cancelled", tone: "muted" },
  received: { label: "Received", tone: "success" },
};

export const REPLY_CLASS: Record<string, { label: string; tone: Tone }> = {
  interested: { label: "Interested", tone: "success" },
  meeting: { label: "Wants a meeting", tone: "success" },
  question: { label: "Asks something", tone: "warning" },
  not_interested: { label: "Not interested", tone: "destructive" },
  opt_out: { label: "Asked to stop", tone: "destructive" },
  automatic: { label: "Automatic", tone: "muted" },
  bounce: { label: "Bounced", tone: "destructive" },
  other: { label: "Unclear", tone: "warning" },
};

export interface MessageView {
  id: string;
  direction: "out" | "in";
  kind: "first" | "followup" | "reply";
  step: number;
  channel: string;
  status: string;
  subject: string | null;
  body: string;
  issues: MessageIssue[];
  error: string | null;
  approvedBy: string | null;
  replyClass: string | null;
  objection: string | null;
  fromAddress: string | null;
  to: string | null;
  at: Date;
  sendAfter: Date | null;
}

/** A database row (with its contact's address) as the card wants it. */
export function toView(row: {
  m: {
    id: string;
    direction: "out" | "in";
    kind: "first" | "followup" | "reply";
    step: number;
    channel: string;
    status: string;
    subject: string | null;
    body: string;
    issues: MessageIssue[];
    error: string | null;
    approvedBy: string | null;
    replyClass: string | null;
    objection: string | null;
    fromAddress: string | null;
    sentAt: Date | null;
    receivedAt: Date | null;
    createdAt: Date;
    sendAfter: Date | null;
  };
  to: string | null;
}): MessageView {
  const { m } = row;
  return {
    id: m.id,
    direction: m.direction,
    kind: m.kind,
    step: m.step,
    channel: m.channel,
    status: m.status,
    subject: m.subject,
    body: m.body,
    issues: m.issues,
    error: m.error,
    approvedBy: m.approvedBy,
    replyClass: m.replyClass,
    objection: m.objection,
    fromAddress: m.fromAddress,
    to: row.to,
    at: m.sentAt ?? m.receivedAt ?? m.createdAt,
    sendAfter: m.sendAfter,
  };
}
