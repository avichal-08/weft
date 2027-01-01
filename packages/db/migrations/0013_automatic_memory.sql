CREATE TABLE "memory_review_queue" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	CONSTRAINT "memory_settings_singleton" CHECK ("memory_settings"."id" = 1),
	CONSTRAINT "memory_settings_lease_pair" CHECK (("memory_settings"."lease_token" is null) = ("memory_settings"."lease_until" is null))
);
--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "source_run_id" uuid;--> statement-breakpoint
ALTER TABLE "memory_review_queue" ADD CONSTRAINT "memory_review_queue_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_review_order_idx" ON "memory_review_queue" USING btree ("queued_at","run_id");--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_source_run_id_runs_id_fk" FOREIGN KEY ("source_run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
INSERT INTO "memory_settings" DEFAULT VALUES;
