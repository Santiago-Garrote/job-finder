CREATE TYPE "public"."apply_rule_status" AS ENUM('draft', 'active', 'disabled');--> statement-breakpoint
CREATE TABLE "apply_rule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"domain" text,
	"system" text,
	"steps" jsonb NOT NULL,
	"status" "apply_rule_status" DEFAULT 'draft' NOT NULL,
	"source" text DEFAULT 'ai' NOT NULL,
	"worked" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"failed_in_a_row" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "apply_url" text;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "apply_system" text;--> statement-breakpoint
CREATE INDEX "apply_rule_domain" ON "apply_rule" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "apply_rule_system" ON "apply_rule" USING btree ("system");