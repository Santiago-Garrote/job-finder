CREATE TABLE "job_hunt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"goal" text DEFAULT '' NOT NULL,
	"yes" text DEFAULT '' NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "search" ADD COLUMN "hunt_id" uuid;--> statement-breakpoint
ALTER TABLE "search" ADD CONSTRAINT "search_hunt_id_job_hunt_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."job_hunt"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- The job search so far becomes the first hunt, with every existing search in it.
INSERT INTO "job_hunt" ("name", "yes") SELECT 'Job search', 'An interview' WHERE EXISTS (SELECT 1 FROM "search") OR EXISTS (SELECT 1 FROM "job");--> statement-breakpoint
UPDATE "search" SET "hunt_id" = (SELECT "id" FROM "job_hunt" ORDER BY "created_at" LIMIT 1) WHERE "hunt_id" IS NULL;
