-- How a service's times are laid out on its booking page, and the first day of the week.
--
-- `appointments.booking_layout`: MONTH (as before), WEEK (a week, hour by hour) or COLUMN (a week, one list a day).
-- `platform_settings.week_starts_on`: 0 = Sunday to 6 = Saturday; 1 = Monday, as before.
--
-- Locks: columns with a constant default (no rewrite); the CHECKs scan two small tables.
BEGIN;

ALTER TABLE "appointments" ADD COLUMN "booking_layout" VARCHAR(8) NOT NULL DEFAULT 'MONTH';
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_booking_layout_check" CHECK ("booking_layout" IN ('MONTH', 'WEEK', 'COLUMN'));

ALTER TABLE "platform_settings" ADD COLUMN "week_starts_on" SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_week_starts_on_check" CHECK ("week_starts_on" BETWEEN 0 AND 6);

COMMIT;
