-- Zusätzliche Absicherung für die beim Container-Start angelegte Datenbank.
-- Die migrierbare Quelle der Wahrheit ist apps/api/drizzle/0000_*.sql
-- (dort wird citext ebenfalls erzeugt — nötig für jede frisch angelegte DB).
CREATE EXTENSION IF NOT EXISTS citext;
