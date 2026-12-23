-- The site owner's own address, a privacy policy link, and a booking whose place was changed.
--
-- `platform_settings.owner_email`: where the owner's booking emails go. Their account comes from the platform with a
-- placeholder address nothing can reach. Read only by the code that sends emails and by who changes these settings.
-- `platform_settings.privacy_url`: the business's own privacy policy, linked from the booking form and the footer.
-- `bookings.place_changed`: its address, number or link was changed after it was booked, and who still has to hear:
-- 0 nobody, 1 the client, 2 the client and the hosts. The outbox drain tells them, then sets it back to 0.
-- `booking_attempts.kind` gains `message` (one staff account's emails to clients).
--
-- Locks: columns with no default or a constant one (no rewrite, no scan). The CHECK swap reads `booking_attempts`, which
-- keeps one day of rows.
BEGIN;

ALTER TABLE "platform_settings" ADD COLUMN "owner_email" VARCHAR(254), ADD COLUMN "privacy_url" VARCHAR(500);
ALTER TABLE "bookings" ADD COLUMN "place_changed" SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check"
  CHECK ("kind" IN ('book', 'manage', 'guestEmail', 'guestInvite', 'guests', 'staffBook', 'findLink', 'findEmail', 'calendar', 'message'));

COMMIT;
