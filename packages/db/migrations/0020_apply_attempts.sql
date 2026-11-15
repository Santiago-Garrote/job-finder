CREATE TABLE "apply_attempt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"application_id" uuid,
	"source" text NOT NULL,
	"lane" text,
	"outcome" text NOT NULL,
	"help" text,
	"note" text
);
--> statement-breakpoint
ALTER TABLE "apply_attempt" ADD CONSTRAINT "apply_attempt_application_id_application_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "apply_attempt_at" ON "apply_attempt" USING btree ("at");--> statement-breakpoint
-- Before attempts were recorded: each application tried so far counts once, as it stands now.
INSERT INTO "apply_attempt" ("at", "application_id", "source", "lane", "outcome", "help", "note")
SELECT a.last_attempt_at, a.id, j.source::text, a.lane, a.status::text,
  CASE
    WHEN a.status = 'failed' AND a.handoff IS NOT NULL THEN 'gave_up'
    WHEN a.handoff IS NOT NULL AND a.status IN ('needs_attention', 'external') THEN a.handoff->>'kind'
    WHEN a.status = 'needs_attention' AND a.error ILIKE '%security check%' THEN 'security_check'
    WHEN a.status = 'needs_attention' THEN 'finish'
    WHEN a.status = 'external' THEN 'manual'
  END,
  CASE WHEN a.status IN ('needs_attention', 'external') OR a.handoff IS NOT NULL THEN left(a.error, 1000) END
FROM "application" a JOIN "job" j ON j.id = a.job_id
WHERE a.last_attempt_at IS NOT NULL AND a.status NOT IN ('queued', 'in_progress');
