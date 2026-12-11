import type { CvDocument, JobRequirements, Pay, Profile, TailorPlan, ValidationIssue } from "@jf/core";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const jobSource = pgEnum("job_source", [
  "linkedin",
  "greenhouse",
  "lever",
  "ashby",
  "workable",
  "manual",
  "freelancer",
  "hackernews",
  "weworkremotely",
]);

/** Employment or not; see @jf/core Engagement. */
export const engagement = pgEnum("engagement", ["full_time", "part_time", "contract", "freelance", "temporary", "internship"]);

/**
 * Single-user app: one profile row (id = 1). The profile is a validated JSON document
 * (see @jf/core Profile) rather than a dozen tables; it's always read and written whole.
 */
export const profile = pgTable("profile", {
  id: integer("id").primaryKey().default(1),
  data: jsonb("data").$type<Profile>().notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A job hunt: one track of the job search (junior backend full-time, freelance contracts…),
 * the job search's campaign. It says what you're after; its searches find the jobs, and the
 * jobs and applications they lead to are its own, with their own steps and results. The
 * profile is shared by every hunt (it's what applications may claim).
 */
export const jobHunt = pgTable("job_hunt", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** What you want: role, level, kind of work, where, pay. */
  goal: text("goal").notNull().default(""),
  /** What counts as a yes: an interview, an offer. */
  yes: text("yes").notNull().default(""),
  /** Its searches don't run and nothing is applied to by itself; what's in flight goes on. */
  paused: boolean("paused").notNull().default(false),
  createdAt: createdAt(),
});

/** A saved search the worker runs on a schedule. */
export const search = pgTable("search", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** The hunt it finds jobs for; none = the first hunt. */
  huntId: uuid("hunt_id").references(() => jobHunt.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  source: jobSource("source").notNull(),
  /** Source-specific query plus filters; validated by @jf/discovery (SearchQuery). */
  query: jsonb("query").$type<Record<string, unknown>>().notNull(),
  enabled: boolean("enabled").notNull().default(true),
  autoApply: boolean("auto_apply").notNull().default(false),
  /** Jobs scoring below this are not auto-applied to. 0–100. */
  minScore: integer("min_score").notNull().default(60),
  /** How often the worker runs this search. */
  intervalHours: integer("interval_hours").notNull().default(6),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  /** Counts from the last run: fetched, kept by filters, new, descriptions read and still missing. */
  lastRunStats: jsonb("last_run_stats").$type<{ fetched: number; kept: number; added: number; described?: number; waiting?: number }>(),
  lastError: text("last_error"),
  createdAt: createdAt(),
});

/** How a LinkedIn job is applied to: in LinkedIn (Easy Apply) or on the company's site. Null = not checked yet. */
export const applyMethod = pgEnum("apply_method", ["easy_apply", "offsite", "unknown"]);

export const jobStatus = pgEnum("job_status", ["new", "shortlisted", "skipped", "applied", "closed"]);

export const job = pgTable(
  "job",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    searchId: uuid("search_id").references(() => search.id, { onDelete: "set null" }),
    source: jobSource("source").notNull(),
    externalId: text("external_id").notNull(),
    url: text("url").notNull(),
    company: text("company").notNull(),
    title: text("title").notNull(),
    location: text("location"),
    remote: boolean("remote"),
    /** Empty = unknown: the source didn't say and the AI hasn't read it yet. */
    engagement: engagement("engagement").array().notNull().default([]),
    /** What it pays, when the posting says (always for Freelancer.com). */
    pay: jsonb("pay").$type<Pay>(),
    applyMethod: applyMethod("apply_method"),
    /** Where a company-site posting applies (resolved by clicking LinkedIn's Apply), and the hiring system there. */
    applyUrl: text("apply_url"),
    applySystem: text("apply_system"),
    /** Outside LinkedIn: how the posting says to apply, as read from it (by email, on a site, or nowhere). */
    applyHow: jsonb("apply_how").$type<ApplyRoute>(),
    /** Null until fetched (LinkedIn lists postings without it); "" when the posting was gone. */
    description: text("description"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    requirements: jsonb("requirements").$type<JobRequirements>(),
    /** 0–100 match between profile and requirements. */
    matchScore: real("match_score"),
    status: jobStatus("status").notNull().default("new"),
    /** Requirement extraction: attempts so far and the last failure. Null requirements + attempts < 3 = pending. */
    analyzeAttempts: integer("analyze_attempts").notNull().default(0),
    analyzeError: text("analyze_error"),
    analyzedAt: timestamp("analyzed_at", { withTimezone: true }),
    discoveredAt: createdAt(),
  },
  (t) => [uniqueIndex("job_source_external_id").on(t.source, t.externalId), index("job_status_idx").on(t.status)],
);

export const cvKind = pgEnum("cv_kind", ["base", "tailored"]);

/** An immutable rendered CV. Tailored ones keep the plan and what the validator removed. */
export const cvVersion = pgTable("cv_version", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: cvKind("kind").notNull(),
  jobId: uuid("job_id").references(() => job.id, { onDelete: "cascade" }),
  profileVersion: integer("profile_version").notNull(),
  /**
   * Fingerprint of the parts of the profile that can appear on a CV (not form answers).
   * Equal fingerprint + same job requirements + same language = this CV is still current.
   */
  profileHash: text("profile_hash"),
  /** Language of the rendered CV headings ("en", "es"). */
  lang: text("lang").notNull().default("en"),
  document: jsonb("document").$type<CvDocument>().notNull(),
  plan: jsonb("plan").$type<TailorPlan>(),
  issues: jsonb("issues").$type<ValidationIssue[]>(),
  provider: text("provider"),
  model: text("model"),
  pdfPath: text("pdf_path"),
  createdAt: createdAt(),
});

export const applicationStatus = pgEnum("application_status", [
  "queued",
  "in_progress",
  "submitted",
  /** Filled but not submitted (DRY_RUN). */
  "dry_run",
  /** Stopped on a captcha, checkpoint or unknown required question; needs a human. */
  "needs_attention",
  /** No Easy Apply: the posting sends you to the company's own site. */
  "external",
  "failed",
  "cancelled",
]);

/** One answered form field. `source` says where the answer came from, for review. */
export interface FormAnswer {
  question: string;
  answer: string;
  source: "contact" | "screening" | "ai" | "prefilled" | "cv";
  /** Why the AI chose it (AI answers only). */
  basis?: string;
}

/**
 * What a stopped application needs from you, prepared as far as the app could take it:
 * - captcha: the form is filled up to a captcha only a person may solve
 * - account: the site needs you to sign in (or sign up) once; the session is kept
 * - questions: questions only you can answer, in the app
 * - finish: the site's flow beat the bot; the form is filled as far as it got
 * - manual: apply yourself (see the note)
 * state: waiting → requested (you asked for the browser) → open (window up) → done.
 */
export interface Handoff {
  /** confirm: submit was pressed but the site never confirmed it; an email from the company (or you) settles it. */
  kind: "captcha" | "account" | "questions" | "finish" | "manual" | "confirm";
  /** Where to do it: the company's page, or null for questions (answered in the app). */
  url: string | null;
  note: string;
  state: "waiting" | "requested" | "open" | "done";
  at: string;
  notifiedAt?: string;
  /** confirm: who settled it once it's done, and when you were told an email did. */
  settledBy?: "email" | "you";
  settledNotifiedAt?: string;
}

/**
 * A Freelancer.com project as the AI judged it: bid or skip, the hours it would really
 * take, the price and the proposal. Kept for skips too, so you can see how it judges.
 */
/**
 * How far up the bot had to go to get through an application, cheapest first: a saved
 * route replayed (no AI), the standard flow (Easy Apply, email, the usual Apply → fill →
 * Next → Submit), the AI navigator reading the page as text, and the AI seeing a
 * screenshot when that wasn't enough. Whether it then still needed you is the status.
 */
export const AUTOMATION_LEVELS = ["recipe", "standard", "ai", "ai_vision"] as const;
export type AutomationLevel = (typeof AUTOMATION_LEVELS)[number];

/** The worker's two application lanes, run side by side (see @jf/apply apply.ts). */
export type ApplyLane = "linkedin" | "sites";

/** How a posting outside LinkedIn wants applications (see @jf/apply route.ts). */
export interface ApplyRoute {
  method: "email" | "site" | "none";
  email: string | null;
  url: string | null;
  /** A subject the posting asks for ("include HN in the subject"), or null. */
  subject: string | null;
  /** Anything else it asks of applicants, in a sentence; "" when nothing. */
  instructions: string;
}

/** An application sent (or, in a dry run, written) as an email. */
export interface SentEmail {
  to: string;
  subject: string;
  body: string;
  attachments: string[];
  /** Set once it's really sent. */
  messageId?: string;
  sentAt?: string;
}

export interface Bid {
  decision: "bid" | "skip";
  /** Why, in a sentence or two. */
  reason: string;
  /** The AI's estimate of the work, in hours. */
  hours: number;
  /** In the project's currency: the whole price (fixed) or per hour (hourly). */
  amount: number;
  currency: string;
  kind: "fixed" | "hourly";
  /** Days to deliver. */
  days: number;
  /** What the bid earns per hour of the estimate, and the floor it had to clear (from the search's minimum pay). */
  hourlyUsd: number | null;
  floorUsd: number | null;
  proposal: string;
  /** Freelancer.com's id for the placed bid. */
  bidId?: number;
  /** What the client looked like when it was judged (with a token only). */
  client?: { paymentVerified?: boolean; reviews?: number; rating?: number; country?: string };
}

export const application = pgTable(
  "application",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => job.id, { onDelete: "cascade" }),
    cvVersionId: uuid("cv_version_id").references(() => cvVersion.id),
    status: applicationStatus("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    /** Every form field filled, in order. */
    answers: jsonb("answers").$type<FormAnswer[]>(),
    /** Paths under STORAGE_DIR: Playwright trace, screenshots. */
    artifacts: jsonb("artifacts").$type<{ trace?: string; screenshots?: string[] }>(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    /** When the last attempt (dry run or real) finished. Daily caps count these. */
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    /** Dry run or real submission, for the last attempt. */
    dryRun: boolean("dry_run").notNull().default(false),
    /** Required questions it stopped on because your profile has no answer. Cleared once they're answered. */
    missing: jsonb("missing").$type<string[]>(),
    /**
     * You asked for it to run again (answered its questions, or "Queue again"): the
     * worker starts it right away, even with auto-apply off. Cleared when it starts.
     */
    retryNow: boolean("retry_now").notNull().default(false),
    /** What it needs from you when it stopped; cleared when it's queued again. */
    handoff: jsonb("handoff").$type<Handoff>(),
    /** Freelancer.com: the AI's bid decision (applications to other sources have none). */
    bid: jsonb("bid").$type<Bid>(),
    /**
     * Which lane last ran it: "linkedin" (your LinkedIn account: Easy Apply, or finding where
     * Apply leads) or "sites" (company sites and email, in their own browser). Daily limits
     * count attempts per lane.
     */
    lane: text("lane").$type<ApplyLane>(),
    /** When it last used your LinkedIn account (Easy Apply, or finding where Apply leads): LinkedIn's daily limit counts these. */
    linkedinAt: timestamp("linkedin_at", { withTimezone: true }),
    /** Applied by email: what was (or, in a dry run, would be) sent. */
    email: jsonb("email").$type<SentEmail>(),
    /** How far up the bot had to go on its last attempt (AUTOMATION_LEVELS). */
    level: text("level").$type<AutomationLevel>(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("application_job").on(t.jobId), index("application_status_idx").on(t.status)],
);

/** What happened after submitting. Drives the funnel metrics. */
export const applicationEventType = pgEnum("application_event_type", [
  /** The company confirmed it got the application. */
  "received",
  "viewed",
  "response",
  /** A test, take-home or coding challenge. */
  "assessment",
  "interview",
  "offer",
  "rejected",
  "ghosted",
  "withdrawn",
  "note",
]);

export const eventSource = pgEnum("event_source", ["email", "manual", "system"]);

/**
 * An email from your inbox that looks job-related: kept as a short record (sender,
 * subject, excerpt), never the whole message. Matched ones become application events.
 */
export const mailMessage = pgTable(
  "mail_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** RFC 822 Message-ID: the same email is never processed twice. */
    messageId: text("message_id").notNull().unique(),
    uid: integer("uid").notNull(),
    fromAddress: text("from_address").notNull(),
    fromName: text("from_name"),
    subject: text("subject").notNull().default(""),
    /** First part of the text, enough to recognise and classify it. */
    excerpt: text("excerpt").notNull().default(""),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    /** What it says: an event type, or "other" for job emails that change nothing. */
    kind: text("kind").notNull(),
    classifiedBy: text("classified_by").notNull(),
    applicationId: uuid("application_id").references(() => application.id, { onDelete: "set null" }),
    /** matched: an event was recorded; unmatched: you pick the application; ignored: not about an application. */
    state: text("state").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("mail_message_state").on(t.state)],
);

export const applicationEvent = pgTable(
  "application_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => application.id, { onDelete: "cascade" }),
    type: applicationEventType("type").notNull(),
    note: text("note"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    source: eventSource("source").notNull().default("manual"),
    /** The email it came from, when source = email. One event per email. */
    mailId: uuid("mail_id")
      .unique()
      .references(() => mailMessage.id, { onDelete: "set null" }),
    /** When you were told about it (replies worth knowing about); null = not yet. */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
  },
  (t) => [index("application_event_app").on(t.applicationId)],
);

/**
 * Why an attempt stopped on you: a handoff kind, or what isn't about one application —
 * LinkedIn's login expired, LinkedIn showed a security check (auto-apply was paused), or
 * it failed every automatic retry.
 */
export type HelpKind = Handoff["kind"] | "login" | "security_check" | "gave_up";

/**
 * Every finished application attempt (and Freelancer.com bid), kept for good: how it
 * ended and whether it needed you. The Automation page counts these. Unlike
 * application.handoff, which is cleared when it's queued again, a help stays recorded.
 */
export const applyAttempt = pgTable(
  "apply_attempt",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    applicationId: uuid("application_id").references(() => application.id, { onDelete: "set null" }),
    source: text("source").notNull(),
    lane: text("lane").$type<ApplyLane>(),
    /** submitted, dry_run, needs_attention, external, failed, cancelled, queued (logged out). */
    outcome: text("outcome").notNull(),
    help: text("help").$type<HelpKind>(),
    note: text("note"),
    /** How far up the bot had to go (AUTOMATION_LEVELS); null for bids and older attempts. */
    level: text("level").$type<AutomationLevel>(),
  },
  (t) => [index("apply_attempt_at").on(t.at)],
);

export const activityLevel = pgEnum("activity_level", ["info", "warn", "error"]);

/**
 * What the worker did, line by line (the Activity page): searches, scoring, each
 * application step, inbox, handoffs. Kept 30 days. A line about one application or
 * job links to it.
 */
export const activity = pgTable(
  "activity",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    level: activityLevel("level").notNull().default("info"),
    /** A step inside the line before it (an application's progress, a search's results). */
    detail: boolean("detail").notNull().default(false),
    message: text("message").notNull(),
    applicationId: uuid("application_id").references(() => application.id, { onDelete: "set null" }),
    jobId: uuid("job_id").references(() => job.id, { onDelete: "set null" }),
  },
  (t) => [index("activity_at").on(t.at)],
);

/** Key/value settings: caps, dry-run, kill switch. Typed accessors live in settings.ts. */
export const setting = pgTable("setting", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
});

/** Every LLM attempt, including failed ones and fallbacks. Feeds usage/cost metrics. */
export const llmCall = pgTable(
  "llm_call",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    task: text("task").notNull(),
    /** What it was for (LLM_STEPS); null on calls from before steps were recorded. */
    step: text("step"),
    backend: text("backend").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    ok: boolean("ok").notNull(),
    reason: text("reason"),
    error: text("error"),
    latencyMs: integer("latency_ms").notNull(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    costUsd: real("cost_usd"),
    /** Cost at API prices for calls that weren't actually billed (subscription, free tier). */
    costIsNominal: boolean("cost_is_nominal").notNull().default(false),
  },
  (t) => [index("llm_call_at").on(t.at)],
);

/**
 * A required form question that no saved answer covers. Shown under "Questions to
 * answer"; answering one turns it into a screening answer in the profile.
 */
export const pendingQuestion = pgTable("pending_question", {
  id: uuid("id").primaryKey().defaultRandom(),
  question: text("question").notNull(),
  /** Lowercased, whitespace-collapsed question; one row per distinct question. */
  key: text("key").notNull().unique(),
  /** Field type and choices as the form showed them, so the answer can fit. */
  kind: text("kind").notNull(),
  options: jsonb("options").$type<string[]>().notNull().default([]),
  timesAsked: integer("times_asked").notNull().default(1),
  /** The job where it was asked last, for context. */
  lastJobId: uuid("last_job_id").references(() => job.id, { onDelete: "set null" }),
  firstSeenAt: createdAt(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
});

export const applyRuleStatus = pgEnum("apply_rule_status", ["draft", "active", "disabled"]);

/**
 * A learned way through a company's application site: steps from a fixed vocabulary
 * (click, fill, upload, submit, expect; see @jf/apply rules.ts), replayed without AI.
 * Learned by the AI fallback as a draft; active after a successful dry run; disabled
 * after 3 failures in a row.
 */
export const applyRule = pgTable(
  "apply_rule",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Host it applies to ("careers.acme.com"); null for a rule matched by system only. */
    domain: text("domain"),
    /** Hiring system it applies to ("greenhouse"); null for a domain-specific rule. */
    system: text("system"),
    steps: jsonb("steps").$type<unknown[]>().notNull(),
    status: applyRuleStatus("status").notNull().default("draft"),
    source: text("source").notNull().default("ai"),
    worked: integer("worked").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    /** Failures since the last success; 3 disables the rule. */
    failedInARow: integer("failed_in_a_row").notNull().default(0),
    lastError: text("last_error"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    learnedAt: createdAt(),
  },
  (t) => [index("apply_rule_domain").on(t.domain), index("apply_rule_system").on(t.system)],
);

/**
 * A paired phone (the Android companion, see PLAN-phone.md). Only a hash of its token is
 * kept; the token itself is given to the phone once, when it pairs.
 */
export const phoneDevice = pgTable("phone_device", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** The phone's model, as it said when pairing. */
  name: text("name").notNull(),
  /** sha256 of the bearer token, hex. */
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: createdAt(),
  /** Its last connection or answered ping; recent = connected now. */
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
});

/** What a phone news note says; the phone server adds its buttons (see @jf/phone notes.ts). */
export interface PhoneNewsContent {
  title: string;
  body: string;
  /** The page to open (the application in the web app). */
  url?: string;
  /** A test note's reply, shown under its body. */
  status?: string;
}

/**
 * What the phone is told that has no other source of truth: whatever the worker's
 * notifier sends (replies, the daily summary, problems), and test notes from Settings.
 * Kept 7 days or until dismissed, so it survives the phone reconnecting.
 */
export const phoneNews = pgTable(
  "phone_news",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** news: from the notifier; test: "Send test" in Settings. */
    kind: text("kind").$type<"news" | "test">().notNull().default("news"),
    note: jsonb("note").$type<PhoneNewsContent>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("phone_news_created").on(t.createdAt)],
);
