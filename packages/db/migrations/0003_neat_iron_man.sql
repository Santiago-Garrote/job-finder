ALTER TABLE "job" ADD COLUMN "analyze_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "analyze_error" text;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "analyzed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "search" ADD COLUMN "interval_hours" integer DEFAULT 6 NOT NULL;--> statement-breakpoint
ALTER TABLE "search" ADD COLUMN "last_run_stats" jsonb;--> statement-breakpoint
ALTER TABLE "search" ADD COLUMN "last_error" text;