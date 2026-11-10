ALTER TYPE "public"."application_status" ADD VALUE 'external' BEFORE 'failed';--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN "last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN "dry_run" boolean DEFAULT false NOT NULL;