CREATE TABLE "conversation_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"code_hint" text NOT NULL,
	"max_uses" integer,
	"used_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Bestandsgruppen nachziehen: der Ersteller wird Admin. Alt-`owner` bleibt als
-- lesbarer Wert erhalten (wird überall wie `admin` behandelt), `member` wird
-- angehoben. Idempotent, weil nur `member` betroffen ist.
UPDATE "conversation_members" AS cm
SET "role" = 'admin'
FROM "conversations" AS c
WHERE cm."conversation_id" = c."id"
  AND cm."user_id" = c."created_by"
  AND c."kind" = 'group'
  AND cm."role" = 'member';
--> statement-breakpoint
-- Rollen-Vokabular absichern (Alt-Wert `owner` bleibt zulässig).
ALTER TABLE "conversation_members"
  DROP CONSTRAINT IF EXISTS "conversation_members_role_check";
--> statement-breakpoint
ALTER TABLE "conversation_members"
  ADD CONSTRAINT "conversation_members_role_check"
  CHECK ("role" IN ('admin', 'member', 'owner'));
--> statement-breakpoint
ALTER TABLE "conversation_invites" ADD CONSTRAINT "conversation_invites_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_invites" ADD CONSTRAINT "conversation_invites_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_invites_code_hash_key" ON "conversation_invites" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "conversation_invites_conversation_idx" ON "conversation_invites" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "conversation_invites_expires_idx" ON "conversation_invites" USING btree ("expires_at");
