import { boolean, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * Outreach campaigns (see DESIGN-outreach.md): an idea → the people or organizations it's
 * for → messages to them, on whatever channel each has → what came back. A job search is
 * one kind of campaign; its applications keep their own tables (application, application_event).
 */

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const CAMPAIGN_KINDS = ["sales", "services", "collaborators", "job_search"] as const;
export type CampaignKind = (typeof CAMPAIGN_KINDS)[number];

export const CHANNELS = ["email", "linkedin", "form", "whatsapp", "phone"] as const;
export type Channel = (typeof CHANNELS)[number];

/**
 * How a channel sends in a campaign:
 * - draft: written for you; you send it yourself and mark it sent
 * - approve: written and truth-checked; it goes once you approve it
 * - auto: written, truth-checked and sent within the caps without asking
 */
export type ChannelMode = "draft" | "approve" | "auto";

export interface ChannelSettings {
  mode: ChannelMode;
  /** Sends per day on this channel, for this campaign. 0 = none. */
  dailyCap: number;
  /** Minimum minutes between two sends (a random extra of up to the same again is added). */
  gapMinutes: number;
}

export type CampaignChannels = Partial<Record<Channel, ChannelSettings>>;

export const DEFAULT_CHANNELS: CampaignChannels = {
  email: { mode: "approve", dailyCap: 15, gapMinutes: 10 },
  linkedin: { mode: "draft", dailyCap: 5, gapMinutes: 30 },
  form: { mode: "draft", dailyCap: 10, gapMinutes: 15 },
  whatsapp: { mode: "draft", dailyCap: 5, gapMinutes: 30 },
  phone: { mode: "draft", dailyCap: 0, gapMinutes: 0 },
};

export interface FollowUpPolicy {
  /** Days after the previous message for each follow-up; its length is the cap. */
  days: number[];
}

/** When sends go out, in this machine's time zone. */
export interface SendWindow {
  fromHour: number;
  toHour: number;
  weekdaysOnly: boolean;
}

export const campaign = pgTable("campaign", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  kind: text("kind").$type<CampaignKind>().notNull(),
  /** What you offer or look for. */
  goal: text("goal").notNull().default(""),
  /** What a "yes" is: a call, a reply, a sale. Reaching it is "won". */
  yes: text("yes").notNull().default(""),
  /** Who it's for and why, for the research and the messages. */
  targetProfile: text("target_profile").notNull().default(""),
  /**
   * Everything messages may claim: the product, real clients, prices, links. The truth
   * check rejects numbers and names that aren't here or in the target's research.
   */
  facts: text("facts").notNull().default(""),
  /** How you want messages to sound, beyond the built-in rules. */
  guidelines: text("guidelines").notNull().default(""),
  /** Language of the messages ("en", "es"); a target's own language wins when known. */
  lang: text("lang").notNull().default("en"),
  /** Under every message; empty = your name from the profile. */
  signature: text("signature").notNull().default(""),
  channels: jsonb("channels").$type<CampaignChannels>().notNull().default(DEFAULT_CHANNELS),
  followUp: jsonb("follow_up").$type<FollowUpPolicy>().notNull().default({ days: [4, 9] }),
  /** Answer people's replies without asking (auto channels only); you're told when a stage changes. */
  autoReply: boolean("auto_reply").notNull().default(false),
  /** Write everything, send nothing: sends are recorded as dry runs. */
  dryRun: boolean("dry_run").notNull().default(true),
  sendWindow: jsonb("send_window").$type<SendWindow>().notNull().default({ fromHour: 9, toHour: 18, weekdaysOnly: true }),
  paused: boolean("paused").notNull().default(false),
  createdAt: createdAt(),
});

export const TARGET_STAGES = ["new", "contacted", "engaged", "meeting", "won", "lost"] as const;
export type TargetStage = (typeof TARGET_STAGES)[number];
export const targetStage = pgEnum("target_stage", TARGET_STAGES);

export const target = pgTable(
  "target",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"org" | "person">().notNull().default("org"),
    /** The organization's or person's name. */
    name: text("name").notNull(),
    /** A person's organization. */
    org: text("org"),
    website: text("website"),
    /** Website domain, else first email, else lowercased name: the same target is never added twice. */
    dedupKey: text("dedup_key").notNull(),
    /** 0–100, and why. */
    fit: integer("fit"),
    fitReason: text("fit_reason"),
    /** What's known about them, with the sources; the messages are built from it. */
    research: text("research").notNull().default(""),
    /** How it was found (a URL, "CSV import", "you"). */
    foundVia: text("found_via").notNull().default("you"),
    /** Language to write to them in, when known. */
    lang: text("lang"),
    stage: targetStage("stage").notNull().default("new"),
    stageAt: timestamp("stage_at", { withTimezone: true }).notNull().defaultNow(),
    /** They said no or asked to stop: nothing more is ever sent to them in this campaign. */
    doNotContact: boolean("do_not_contact").notNull().default(false),
    /** You checked the name, website and research; gathered data is unverified until then. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /** What's next and when, for the Today page. */
    nextAction: text("next_action"),
    nextActionAt: timestamp("next_action_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("target_campaign_key").on(t.campaignId, t.dedupKey), index("target_stage_idx").on(t.campaignId, t.stage)],
);

export const contactStatus = pgEnum("contact_status", ["unverified", "verified", "wrong", "bounced"]);

/** One way to reach a target. The best working one of the channels a campaign uses is picked per message. */
export const contactPoint = pgTable(
  "contact_point",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id")
      .notNull()
      .references(() => target.id, { onDelete: "cascade" }),
    channel: text("channel").$type<Channel>().notNull(),
    /** An address, a profile URL, a number, a form URL. */
    value: text("value").notNull(),
    /** Who answers there, when it's a person. */
    person: text("person"),
    role: text("role"),
    /** Where it came from. */
    source: text("source").notNull().default("you"),
    status: contactStatus("status").notNull().default("unverified"),
    /** Lower goes first among one channel's points. */
    priority: integer("priority").notNull().default(0),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("contact_point_value").on(t.targetId, t.channel, t.value), index("contact_point_value_idx").on(t.value)],
);

/** Something made for one target: a private demo link, a file, a page. */
export const material = pgTable("material", {
  id: uuid("id").primaryKey().defaultRandom(),
  targetId: uuid("target_id")
    .notNull()
    .references(() => target.id, { onDelete: "cascade" }),
  kind: text("kind").$type<"link" | "file" | "page">().notNull(),
  label: text("label").notNull(),
  /** A link the message may include. */
  url: text("url"),
  /** A file under STORAGE_DIR to attach. */
  path: text("path"),
  createdAt: createdAt(),
});

export const MESSAGE_STATUSES = ["draft", "approved", "sending", "sent", "dry_run", "failed", "cancelled", "received"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** What a reply says, for the stage it moves the target to and whether it's yours to answer. */
export const REPLY_CLASSES = ["interested", "meeting", "question", "not_interested", "opt_out", "automatic", "bounce", "other"] as const;
export type ReplyClass = (typeof REPLY_CLASSES)[number];

export interface MessageIssue {
  kind: "new_number" | "new_name" | "semicolon" | "filler" | "too_long" | "no_way_out" | "reveals_tracking" | "placeholder";
  detail: string;
}

export const outreachMessage = pgTable(
  "outreach_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    targetId: uuid("target_id")
      .notNull()
      .references(() => target.id, { onDelete: "cascade" }),
    contactPointId: uuid("contact_point_id").references(() => contactPoint.id, { onDelete: "set null" }),
    channel: text("channel").$type<Channel>().notNull(),
    direction: text("direction").$type<"out" | "in">().notNull(),
    /** first, followup or reply (out); reply (in). */
    kind: text("kind").$type<"first" | "followup" | "reply">().notNull(),
    /** Follow-up number (1, 2…); 0 otherwise. */
    step: integer("step").notNull().default(0),
    subject: text("subject"),
    body: text("body").notNull(),
    status: text("status").$type<MessageStatus>().notNull(),
    /** Who let it go: you, or the campaign's auto mode. */
    approvedBy: text("approved_by").$type<"you" | "auto">(),
    /** What the truth check found in the last version written. Empty = clean. */
    issues: jsonb("issues").$type<MessageIssue[]>().notNull().default([]),
    /**
     * One per thing that may be sent (`<target>:first`, `<target>:followup:2`, `<target>:reply:<inbound id>`):
     * nothing is ever written, so never sent, twice.
     */
    idempotencyKey: text("idempotency_key").unique(),
    /** The channel's id: the Message-ID we set on an email (known before sending), the platform's id. */
    externalId: text("external_id"),
    /** The Message-ID this answers (email threading). */
    inReplyTo: text("in_reply_to"),
    /** Inbound: who wrote it. */
    fromAddress: text("from_address"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    /** Not before this (follow-ups, auto-replies). */
    sendAfter: timestamp("send_after", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    /** Inbound: what it says, the objection in it, and whether the AI or a pattern said so. */
    replyClass: text("reply_class").$type<ReplyClass>(),
    objection: text("objection"),
    classifiedBy: text("classified_by"),
    createdAt: createdAt(),
  },
  (t) => [
    index("outreach_message_target").on(t.targetId, t.createdAt),
    index("outreach_message_status").on(t.status),
    index("outreach_message_external").on(t.externalId),
  ],
);

export const OUTREACH_EVENT_TYPES = [
  "drafted",
  "approved",
  "sent",
  "dry_run",
  "failed",
  "delivered",
  "bounced",
  "opened",
  "visited",
  "clicked",
  "replied",
  "opted_out",
  "stage",
  "note",
] as const;
export type OutreachEventType = (typeof OUTREACH_EVENT_TYPES)[number];

/** Everything that happened to a target, raw payload included. */
export const outreachEvent = pgTable(
  "outreach_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    targetId: uuid("target_id")
      .notNull()
      .references(() => target.id, { onDelete: "cascade" }),
    messageId: uuid("message_id").references(() => outreachMessage.id, { onDelete: "set null" }),
    type: text("type").$type<OutreachEventType>().notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** A person did it (true), a scanner or preview did (false), or it can't be told (null). */
    human: boolean("human"),
    source: text("source").$type<"email" | "relay" | "linkedin" | "whatsapp" | "manual" | "system">().notNull().default("system"),
    note: text("note"),
    raw: jsonb("raw"),
    /** Stage changes: when you were told. */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
  },
  (t) => [index("outreach_event_target").on(t.targetId, t.at), index("outreach_event_at").on(t.at)],
);
