-- Languages for clients (docs/FEATURE-LIST.md: C17). English alone until the owner offers another.
--
-- `platform_settings.client_language`    what a client reads when nothing says otherwise.
-- `platform_settings.client_languages`   the other languages offered: a JSON array of codes, [] = none. Which codes there
--                                        are is the code's to know (src/lib/i18n/languages.ts): one it doesn't know is left out.
-- `bookings.locale`                      the language it was booked in, for its later emails and pages; null = the default.
-- `poll_votes.locale`, `waitlist_entries.locale`, `connect_requests.locale`, `unfinished_bookings.locale`
--                                        the same for what somebody starts without a booking (an event's tickets:
--                                        20261223230000_languages_events).
--
-- Locks: a nullable column, and columns with a constant default (no rewrite); the CHECKs scan the one settings row, and the
-- others are added NOT VALID (every row there has null), so nothing is scanned under their locks.
BEGIN;

ALTER TABLE "platform_settings"
    ADD COLUMN "client_language" VARCHAR(8) NOT NULL DEFAULT 'en',
    ADD COLUMN "client_languages" JSONB NOT NULL DEFAULT '[]',
    ADD CONSTRAINT "platform_settings_client_language_check" CHECK ("client_language" ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
    ADD CONSTRAINT "platform_settings_client_languages_check" CHECK (jsonb_typeof("client_languages") = 'array' AND jsonb_array_length("client_languages") <= 20);

ALTER TABLE "bookings"
    ADD COLUMN "locale" VARCHAR(8),
    ADD CONSTRAINT "bookings_locale_check" CHECK ("locale" IS NULL OR "locale" ~ '^[a-z]{2,3}(-[A-Z]{2})?$') NOT VALID;

ALTER TABLE "poll_votes"
    ADD COLUMN "locale" VARCHAR(8),
    ADD CONSTRAINT "poll_votes_locale_check" CHECK ("locale" IS NULL OR "locale" ~ '^[a-z]{2,3}(-[A-Z]{2})?$') NOT VALID;

ALTER TABLE "waitlist_entries"
    ADD COLUMN "locale" VARCHAR(8),
    ADD CONSTRAINT "waitlist_entries_locale_check" CHECK ("locale" IS NULL OR "locale" ~ '^[a-z]{2,3}(-[A-Z]{2})?$') NOT VALID;

ALTER TABLE "connect_requests"
    ADD COLUMN "locale" VARCHAR(8),
    ADD CONSTRAINT "connect_requests_locale_check" CHECK ("locale" IS NULL OR "locale" ~ '^[a-z]{2,3}(-[A-Z]{2})?$') NOT VALID;

ALTER TABLE "unfinished_bookings"
    ADD COLUMN "locale" VARCHAR(8),
    ADD CONSTRAINT "unfinished_bookings_locale_check" CHECK ("locale" IS NULL OR "locale" ~ '^[a-z]{2,3}(-[A-Z]{2})?$') NOT VALID;

COMMIT;
