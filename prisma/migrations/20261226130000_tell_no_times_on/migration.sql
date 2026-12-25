-- "Email me when visitors find no free time" is on for a new site: an owner with that problem doesn't know there is a switch.
-- It says nothing without an address to write to. A site that has given one already chose, and keeps its choice.
--
-- Locks: a default (no rewrite), one row updated.
BEGIN;

ALTER TABLE "platform_settings" ALTER COLUMN "tell_no_times" SET DEFAULT true;
UPDATE "platform_settings" SET "tell_no_times" = true WHERE "id" = 1 AND "contact_email" IS NULL AND "owner_email" IS NULL;

COMMIT;
