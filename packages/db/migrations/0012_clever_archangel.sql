ALTER TABLE "application" ADD COLUMN "handoff" jsonb;--> statement-breakpoint
ALTER TABLE "application_event" ADD COLUMN "notified_at" timestamp with time zone;--> statement-breakpoint
-- Events from before notifications existed are not announced now.
UPDATE "application_event" SET "notified_at" = now();
