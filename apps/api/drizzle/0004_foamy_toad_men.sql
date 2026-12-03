ALTER TABLE "devices" ADD COLUMN "install_id" text;--> statement-breakpoint
CREATE INDEX "devices_user_install_idx" ON "devices" USING btree ("user_id","install_id");