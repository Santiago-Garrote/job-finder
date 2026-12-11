CREATE TYPE "public"."contact_status" AS ENUM('unverified', 'verified', 'wrong', 'bounced');--> statement-breakpoint
CREATE TYPE "public"."target_stage" AS ENUM('new', 'contacted', 'engaged', 'meeting', 'won', 'lost');--> statement-breakpoint
CREATE TABLE "campaign" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"goal" text DEFAULT '' NOT NULL,
	"yes" text DEFAULT '' NOT NULL,
	"target_profile" text DEFAULT '' NOT NULL,
	"facts" text DEFAULT '' NOT NULL,
	"guidelines" text DEFAULT '' NOT NULL,
	"lang" text DEFAULT 'en' NOT NULL,
	"signature" text DEFAULT '' NOT NULL,
	"channels" jsonb DEFAULT '{"email":{"mode":"approve","dailyCap":15,"gapMinutes":10},"linkedin":{"mode":"draft","dailyCap":5,"gapMinutes":30},"form":{"mode":"draft","dailyCap":10,"gapMinutes":15},"whatsapp":{"mode":"draft","dailyCap":5,"gapMinutes":30},"phone":{"mode":"draft","dailyCap":0,"gapMinutes":0}}'::jsonb NOT NULL,
	"follow_up" jsonb DEFAULT '{"days":[4,9]}'::jsonb NOT NULL,
	"auto_reply" boolean DEFAULT false NOT NULL,
	"dry_run" boolean DEFAULT true NOT NULL,
	"send_window" jsonb DEFAULT '{"fromHour":9,"toHour":18,"weekdaysOnly":true}'::jsonb NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_point" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"value" text NOT NULL,
	"person" text,
	"role" text,
	"source" text DEFAULT 'you' NOT NULL,
	"status" "contact_status" DEFAULT 'unverified' NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "material" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"url" text,
	"path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outreach_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"message_id" uuid,
	"type" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"human" boolean,
	"source" text DEFAULT 'system' NOT NULL,
	"note" text,
	"raw" jsonb,
	"notified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "outreach_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"contact_point_id" uuid,
	"channel" text NOT NULL,
	"direction" text NOT NULL,
	"kind" text NOT NULL,
	"step" integer DEFAULT 0 NOT NULL,
	"subject" text,
	"body" text NOT NULL,
	"status" text NOT NULL,
	"approved_by" text,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"idempotency_key" text,
	"external_id" text,
	"in_reply_to" text,
	"from_address" text,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"send_after" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	"reply_class" text,
	"objection" text,
	"classified_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outreach_message_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "target" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"kind" text DEFAULT 'org' NOT NULL,
	"name" text NOT NULL,
	"org" text,
	"website" text,
	"dedup_key" text NOT NULL,
	"fit" integer,
	"fit_reason" text,
	"research" text DEFAULT '' NOT NULL,
	"found_via" text DEFAULT 'you' NOT NULL,
	"lang" text,
	"stage" "target_stage" DEFAULT 'new' NOT NULL,
	"stage_at" timestamp with time zone DEFAULT now() NOT NULL,
	"do_not_contact" boolean DEFAULT false NOT NULL,
	"verified_at" timestamp with time zone,
	"next_action" text,
	"next_action_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_point" ADD CONSTRAINT "contact_point_target_id_target_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."target"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material" ADD CONSTRAINT "material_target_id_target_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."target"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_event" ADD CONSTRAINT "outreach_event_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_event" ADD CONSTRAINT "outreach_event_target_id_target_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."target"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_event" ADD CONSTRAINT "outreach_event_message_id_outreach_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."outreach_message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_message" ADD CONSTRAINT "outreach_message_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_message" ADD CONSTRAINT "outreach_message_target_id_target_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."target"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_message" ADD CONSTRAINT "outreach_message_contact_point_id_contact_point_id_fk" FOREIGN KEY ("contact_point_id") REFERENCES "public"."contact_point"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "target" ADD CONSTRAINT "target_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_point_value" ON "contact_point" USING btree ("target_id","channel","value");--> statement-breakpoint
CREATE INDEX "contact_point_value_idx" ON "contact_point" USING btree ("value");--> statement-breakpoint
CREATE INDEX "outreach_event_target" ON "outreach_event" USING btree ("target_id","at");--> statement-breakpoint
CREATE INDEX "outreach_event_at" ON "outreach_event" USING btree ("at");--> statement-breakpoint
CREATE INDEX "outreach_message_target" ON "outreach_message" USING btree ("target_id","created_at");--> statement-breakpoint
CREATE INDEX "outreach_message_status" ON "outreach_message" USING btree ("status");--> statement-breakpoint
CREATE INDEX "outreach_message_external" ON "outreach_message" USING btree ("external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "target_campaign_key" ON "target" USING btree ("campaign_id","dedup_key");--> statement-breakpoint
CREATE INDEX "target_stage_idx" ON "target" USING btree ("campaign_id","stage");