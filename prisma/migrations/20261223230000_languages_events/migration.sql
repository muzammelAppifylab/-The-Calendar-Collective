-- Languages for clients: event tickets (docs/FEATURE-LIST.md: C17). After the migration that makes the table.
--
-- `event_signups.locale`   the language the ticket was taken in, for its later emails and its page; null = the default.
--
-- Locks: a nullable column, and a CHECK added NOT VALID (every row there has null): nothing is scanned under its lock.
BEGIN;

ALTER TABLE "event_signups"
    ADD COLUMN "locale" VARCHAR(8),
    ADD CONSTRAINT "event_signups_locale_check" CHECK ("locale" IS NULL OR "locale" ~ '^[a-z]{2,3}(-[A-Z]{2})?$') NOT VALID;

COMMIT;
