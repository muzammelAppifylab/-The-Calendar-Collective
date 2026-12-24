-- Links and the booking page: a date range, a locked time zone, the owner's own policy, calendar and thank-you texts,
-- which email domains may book, an address kept until the booking is made, a banner, follow-on questions, campaign
-- tags, the look of the booking pages and the owner's own words.
--
-- `appointments`: every new column is off by default, so a service books exactly as before.
--   `booking_from` / `booking_until`: the first and last day clients may book (in its time zone), both or neither;
--     set, they replace `booking_window_days`.
--   `email_rule` / `email_domains`: ANY, only (ALLOW) or never (BLOCK) the domains listed (a JSON array of strings).
--   `banner_file_id` / `banner_url`: the picture above its booking page: a public file in the site's storage.
-- `banner_files`: who uploaded each banner, and its link once the upload is complete. A file is only ever used by a
--   service, or deleted from the storage, when it is listed here.
-- `invitee_questions.show_if_*`: shown only when the earlier question at that place has that answer; null = always.
-- `bookings.utm`: the campaign tags of the link it was booked through ({source, medium, campaign, term, content}).
-- `platform_settings.booking_theme`: LIGHT, DARK or AUTO; `word_*`: the owner's words, null = ours.
--
-- Locks: columns with no default or a constant one (no rewrite). The CHECKs on `appointments`, `invitee_questions` and
-- `platform_settings` scan those tables, a handful to a few thousand rows. `bookings`, the big one, gets none.
BEGIN;

CREATE TABLE "banner_files" (
  "file_id" VARCHAR(64) NOT NULL,
  "uploaded_by" INTEGER NOT NULL,
  "url" VARCHAR(1000),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "banner_files_pkey" PRIMARY KEY ("file_id")
);
CREATE INDEX "banner_files_uploaded_by_created_at_idx" ON "banner_files" ("uploaded_by", "created_at");

ALTER TABLE "appointments"
  ADD COLUMN "booking_from" DATE,
  ADD COLUMN "booking_until" DATE,
  ADD COLUMN "lock_timezone" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "policy_text" VARCHAR(1000) NOT NULL DEFAULT '',
  ADD COLUMN "email_rule" VARCHAR(5) NOT NULL DEFAULT 'ANY',
  ADD COLUMN "email_domains" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "hide_address" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "calendar_title" VARCHAR(120) NOT NULL DEFAULT '',
  ADD COLUMN "calendar_text" VARCHAR(1000) NOT NULL DEFAULT '',
  ADD COLUMN "redirect_details" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "banner_file_id" VARCHAR(64),
  ADD COLUMN "banner_url" VARCHAR(1000);
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_booking_dates_check"
    CHECK (("booking_from" IS NULL) = ("booking_until" IS NULL) AND ("booking_from" IS NULL OR "booking_from" <= "booking_until")),
  ADD CONSTRAINT "appointments_email_rule_check" CHECK ("email_rule" IN ('ANY', 'ALLOW', 'BLOCK')),
  ADD CONSTRAINT "appointments_banner_check" CHECK (("banner_file_id" IS NULL) = ("banner_url" IS NULL));
CREATE UNIQUE INDEX "appointments_banner_file_id_key" ON "appointments" ("banner_file_id");
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_banner_file_id_fkey"
  FOREIGN KEY ("banner_file_id") REFERENCES "banner_files" ("file_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "invitee_questions"
  ADD COLUMN "show_if_position" SMALLINT,
  ADD COLUMN "show_if_answer" VARCHAR(100);
ALTER TABLE "invitee_questions" ADD CONSTRAINT "invitee_questions_show_if_check"
  CHECK (("show_if_position" IS NULL) = ("show_if_answer" IS NULL) AND ("show_if_position" IS NULL OR "show_if_position" >= 0));

ALTER TABLE "bookings" ADD COLUMN "utm" JSONB;

ALTER TABLE "platform_settings"
  ADD COLUMN "booking_theme" VARCHAR(5) NOT NULL DEFAULT 'LIGHT',
  ADD COLUMN "word_host" VARCHAR(30),
  ADD COLUMN "word_guest" VARCHAR(30),
  ADD COLUMN "word_event" VARCHAR(30);
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_booking_theme_check" CHECK ("booking_theme" IN ('LIGHT', 'DARK', 'AUTO'));

COMMIT;
