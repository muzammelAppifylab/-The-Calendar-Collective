-- Languages for clients (docs/FEATURE-LIST.md: C17). English alone until the owner offers another.
--
-- `platform_settings.client_language`    what a client reads when nothing says otherwise.
-- `platform_settings.client_languages`   the other languages offered: a JSON array of codes, [] = none. Which codes there
--                                        are is the code's to know (src/lib/i18n/languages.ts): one it doesn't know is left out.
-- `bookings.locale`                      the language it was booked in, for its later emails and pages; null = the default.
--
-- Locks: a nullable column, and columns with a constant default (no rewrite); the CHECKs scan the one settings row, and the
-- one on `bookings` is added NOT VALID (every row there has null), so nothing is scanned under its lock.
BEGIN;

ALTER TABLE "platform_settings"
    ADD COLUMN "client_language" VARCHAR(8) NOT NULL DEFAULT 'en',
    ADD COLUMN "client_languages" JSONB NOT NULL DEFAULT '[]',
    ADD CONSTRAINT "platform_settings_client_language_check" CHECK ("client_language" ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
    ADD CONSTRAINT "platform_settings_client_languages_check" CHECK (jsonb_typeof("client_languages") = 'array' AND jsonb_array_length("client_languages") <= 20);

ALTER TABLE "bookings"
    ADD COLUMN "locale" VARCHAR(8),
    ADD CONSTRAINT "bookings_locale_check" CHECK ("locale" IS NULL OR "locale" ~ '^[a-z]{2,3}(-[A-Z]{2})?$') NOT VALID;

COMMIT;
