CREATE TYPE "public"."engagement" AS ENUM('full_time', 'part_time', 'contract', 'freelance', 'temporary', 'internship');--> statement-breakpoint
ALTER TYPE "public"."job_source" ADD VALUE 'freelancer';--> statement-breakpoint
ALTER TYPE "public"."job_source" ADD VALUE 'hackernews';--> statement-breakpoint
ALTER TYPE "public"."job_source" ADD VALUE 'weworkremotely';--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "engagement" "engagement"[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "pay" jsonb;