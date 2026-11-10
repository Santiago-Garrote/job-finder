CREATE TYPE "public"."apply_method" AS ENUM('easy_apply', 'offsite', 'unknown');--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "apply_method" "apply_method";