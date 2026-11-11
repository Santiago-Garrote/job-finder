CREATE TYPE "public"."event_source" AS ENUM('email', 'manual', 'system');--> statement-breakpoint
ALTER TYPE "public"."application_event_type" ADD VALUE 'received' BEFORE 'viewed';--> statement-breakpoint
ALTER TYPE "public"."application_event_type" ADD VALUE 'assessment' BEFORE 'interview';--> statement-breakpoint
CREATE TABLE "mail_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" text NOT NULL,
	"uid" integer NOT NULL,
	"from_address" text NOT NULL,
	"from_name" text,
	"subject" text DEFAULT '' NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"classified_by" text NOT NULL,
	"application_id" uuid,
	"state" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_message_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
ALTER TABLE "application_event" ADD COLUMN "source" "event_source" DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "application_event" ADD COLUMN "mail_id" uuid;--> statement-breakpoint
ALTER TABLE "mail_message" ADD CONSTRAINT "mail_message_application_id_application_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."application"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_message_state" ON "mail_message" USING btree ("state");--> statement-breakpoint
ALTER TABLE "application_event" ADD CONSTRAINT "application_event_mail_id_mail_message_id_fk" FOREIGN KEY ("mail_id") REFERENCES "public"."mail_message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_event" ADD CONSTRAINT "application_event_mail_id_unique" UNIQUE("mail_id");