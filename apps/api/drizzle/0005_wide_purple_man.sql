-- Hinweis (Dev-DBs): Existieren bereits mehrere AKTIVE Geräte mit gleicher
-- (user_id, install_id), schlägt CREATE UNIQUE INDEX fehl. Vorher bereinigen:
--   SELECT user_id, install_id, count(*) FROM devices
--    WHERE install_id IS NOT NULL AND revoked_at IS NULL
--    GROUP BY 1, 2 HAVING count(*) > 1;
-- Duplikate z. B. per revoked_at = now() stilllegen (Historie bleibt erhalten).
DROP INDEX "devices_user_install_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "devices_user_install_unique" ON "devices" USING btree ("user_id","install_id") WHERE "devices"."install_id" IS NOT NULL AND "devices"."revoked_at" IS NULL;