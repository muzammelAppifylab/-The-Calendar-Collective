-- Text reminders through the owner's own Twilio account (src/server/texts.ts), off until the owner turns them on.
--
-- `bookings.text_phone`: the number the client gave with their tick "Text me a reminder", and `text_yes_at` when they did;
-- both null = no yes, no text. `booking_texts`: one row per text, made when the email reminder it goes with is worked, so a
-- booking gets one text per rule and start. A row is `sending` from before Twilio is asked until it answered: one whose answer
-- never came stays that way or is `failed`, and is never sent again (Twilio has no key that would make a repeat safe).
--
-- Locks: `bookings` and `platform_settings` gain columns that are null or have a constant default (no rewrite).
BEGIN;

ALTER TABLE "platform_settings" ADD COLUMN "sms_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "bookings" ADD COLUMN "text_phone" VARCHAR(16), ADD COLUMN "text_yes_at" TIMESTAMPTZ(3);

CREATE TABLE "booking_texts" (
  "id" BIGSERIAL PRIMARY KEY,
  "booking_id" INTEGER NOT NULL REFERENCES "bookings" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "rule_id" INTEGER NOT NULL,
  "armed_for" TIMESTAMPTZ(3) NOT NULL,
  "status" VARCHAR(8) NOT NULL DEFAULT 'pending',
  "attempts" SMALLINT NOT NULL DEFAULT 0,
  "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "error" VARCHAR(20),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "booking_texts_status_check" CHECK ("status" IN ('pending', 'sending', 'sent', 'skipped', 'failed'))
);
CREATE UNIQUE INDEX "booking_texts_booking_id_rule_id_armed_for_key" ON "booking_texts" ("booking_id", "rule_id", "armed_for");
CREATE INDEX "booking_texts_due_idx" ON "booking_texts" ("next_at") WHERE "status" = 'pending';
CREATE INDEX "booking_texts_created_at_idx" ON "booking_texts" ("created_at");

COMMIT;
