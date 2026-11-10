CREATE TYPE "public"."application_event_type" AS ENUM('viewed', 'response', 'interview', 'offer', 'rejected', 'ghosted', 'withdrawn', 'note');--> statement-breakpoint
CREATE TYPE "public"."application_status" AS ENUM('queued', 'in_progress', 'submitted', 'dry_run', 'needs_attention', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."cv_kind" AS ENUM('base', 'tailored');--> statement-breakpoint
CREATE TYPE "public"."job_source" AS ENUM('linkedin', 'greenhouse', 'lever', 'ashby', 'workable', 'manual');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('new', 'shortlisted', 'skipped', 'applied', 'closed');--> statement-breakpoint
CREATE TABLE "application" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"cv_version_id" uuid,
	"status" "application_status" DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"answers" jsonb,
	"artifacts" jsonb,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"type" "application_event_type" NOT NULL,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cv_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "cv_kind" NOT NULL,
	"job_id" uuid,
	"profile_version" integer NOT NULL,
	"document" jsonb NOT NULL,
	"plan" jsonb,
	"issues" jsonb,
	"provider" text,
	"model" text,
	"pdf_path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"search_id" uuid,
	"source" "job_source" NOT NULL,
	"external_id" text NOT NULL,
	"url" text NOT NULL,
	"company" text NOT NULL,
	"title" text NOT NULL,
	"location" text,
	"remote" boolean,
	"description" text NOT NULL,
	"posted_at" timestamp with time zone,
	"requirements" jsonb,
	"match_score" real,
	"status" "job_status" DEFAULT 'new' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profile" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"data" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "search" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"source" "job_source" NOT NULL,
	"query" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"auto_apply" boolean DEFAULT false NOT NULL,
	"min_score" integer DEFAULT 60 NOT NULL,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application" ADD CONSTRAINT "application_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application" ADD CONSTRAINT "application_cv_version_id_cv_version_id_fk" FOREIGN KEY ("cv_version_id") REFERENCES "public"."cv_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_event" ADD CONSTRAINT "application_event_application_id_application_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_version" ADD CONSTRAINT "cv_version_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job" ADD CONSTRAINT "job_search_id_search_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."search"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_job" ON "application" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "application_status_idx" ON "application" USING btree ("status");--> statement-breakpoint
CREATE INDEX "application_event_app" ON "application_event" USING btree ("application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_source_external_id" ON "job" USING btree ("source","external_id");--> statement-breakpoint
CREATE INDEX "job_status_idx" ON "job" USING btree ("status");