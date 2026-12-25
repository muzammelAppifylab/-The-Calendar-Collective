-- The main colour of the booking pages (buttons, links, chosen days): one of the six the app has, 1 to 6, each checked for
-- readable text on light and on dark pages; null = the site's own.
--
-- Locks: a column without a default (no rewrite); the CHECK reads one row.
BEGIN;

ALTER TABLE "platform_settings" ADD COLUMN "booking_accent" SMALLINT;
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_booking_accent_check" CHECK ("booking_accent" BETWEEN 1 AND 6);

COMMIT;
