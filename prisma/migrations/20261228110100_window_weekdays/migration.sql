-- How far ahead clients can book, counted in weekdays: with `window_weekdays`, `booking_window_days` is the number of
-- weekdays (Monday to Friday, in the zone the hours are in) from today, not of calendar days. The default is as it was.
--
-- Locks: `appointments` gains a column with a constant default (no rewrite) and a CHECK over one small table (one row per
-- service). At most 260 weekdays: whatever day it is, they span at most 364 days (`booking_window_days` itself stops at 365).
BEGIN;

ALTER TABLE "appointments"
  ADD COLUMN "window_weekdays" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "appointments_window_weekdays_check" CHECK (NOT "window_weekdays" OR "booking_window_days" <= 260);

COMMIT;
