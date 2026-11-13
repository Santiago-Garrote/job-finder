ALTER TABLE "application" ADD COLUMN "email" jsonb;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "apply_how" jsonb;--> statement-breakpoint
ALTER TABLE "llm_call" ADD COLUMN "step" text;