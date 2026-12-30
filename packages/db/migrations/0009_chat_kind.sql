CREATE TYPE "public"."session_kind" AS ENUM('coding', 'chat');--> statement-breakpoint
ALTER TABLE "runs" DROP CONSTRAINT "runs_session_id_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "runs" ALTER COLUMN "repo_url" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ALTER COLUMN "mode" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "repo_url" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "kind" "session_kind" DEFAULT 'coding' NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "kind" "session_kind" DEFAULT 'coding' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_id_kind_idx" ON "sessions" USING btree ("id","kind");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_session_kind_fk" FOREIGN KEY ("session_id","kind") REFERENCES "public"."sessions"("id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_kind_repo_check" CHECK (("runs"."kind" = 'coding' and "runs"."repo_url" is not null and "runs"."mode" is not null) or
          ("runs"."kind" = 'chat' and "runs"."session_id" is not null and "runs"."repo_url" is null and
           "runs"."turn" is not null and "runs"."base_ref" is null and "runs"."test_command" is null and "runs"."mode" is null));--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_kind_repo_check" CHECK (("sessions"."kind" = 'coding' and "sessions"."repo_url" is not null) or
          ("sessions"."kind" = 'chat' and "sessions"."repo_url" is null and "sessions"."base_ref" is null and "sessions"."test_command" is null));--> statement-breakpoint
CREATE FUNCTION weft_check_session_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'session kind is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sessions_immutable_kind
BEFORE UPDATE OF kind ON sessions
FOR EACH ROW EXECUTE FUNCTION weft_check_session_kind();
