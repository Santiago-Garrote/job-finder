CREATE TABLE "pending_question" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"question" text NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"times_asked" integer DEFAULT 1 NOT NULL,
	"last_job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_question_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN "missing" jsonb;--> statement-breakpoint
ALTER TABLE "pending_question" ADD CONSTRAINT "pending_question_last_job_id_job_id_fk" FOREIGN KEY ("last_job_id") REFERENCES "public"."job"("id") ON DELETE set null ON UPDATE no action;